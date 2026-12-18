import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { transaction } from '@statusrook/db'
import { invalid, Problem } from '../api/problem.mjs'
import { zoneInput } from '../api/zone.mjs'
import { createAuth } from './adapter.mjs'
import { assertPassphrase, hashPassword } from './passwords.mjs'

const digest = (token) => createHash('sha256').update(token).digest()
const generateToken = () => randomBytes(32).toString('base64url')
const validToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
const rejected = () => new Problem(403, 'Token invalid or expired')

export function canonicalEmail(value) {
  if (typeof value !== 'string') throw invalid()
  const clean = value.trim().toLowerCase()
  if (clean.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(clean)) throw invalid()
  return clean
}

export function nameInput(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 ||
      /[\u0000-\u001f\u007f]/u.test(value)) throw invalid()
  return value.trim()
}

export function roleInput(role) {
  if (!['admin', 'operator', 'viewer'].includes(role)) throw invalid()
  return role
}

export async function audit(client, actor, action, type, target, diff = {}, requestId = null) {
  await client.query(`
    INSERT INTO app.audit(actor_id, action, target_type, target_id, sanitized_diff, request_id)
    VALUES ($1,$2,$3,$4,$5,$6)
  `, [actor, action, type, target, diff, requestId])
}

export async function setupToken(pool) {
  const token = generateToken()
  const result = await pool.query(`UPDATE app.bootstrap SET token_hash=$1, expires_at=now()+interval '15 minutes'
    WHERE singleton AND consumed_at IS NULL`, [digest(token)])
  if (!result.rowCount) throw new Problem(409, 'Setup is already complete')
  return token
}

export async function claim(pool, authConfig, input, requestId) {
  const { token, password } = input
  if (!validToken(token)) throw rejected()
  assertPassphrase(password)
  const email = canonicalEmail(input.email)
  const name = nameInput(input.name)
  const zone = zoneInput(input.zone)
  // Cheap preliminary check before hashing. Repeat under lock before making writes.
  const { rows: [current] } = await pool.query(`
    SELECT token_hash, expires_at > clock_timestamp() AS active, consumed_at FROM app.bootstrap
  `)
  if (current.consumed_at) throw new Problem(409, 'Setup is already complete')
  if (!current.active || !current.token_hash || !timingSafeEqual(current.token_hash, digest(token))) throw rejected()
  const hashed = await hashPassword(password)
  return transaction(pool, async (client) => {
    const { rows: [bootstrap] } = await client.query(`
      SELECT token_hash, expires_at > clock_timestamp() AS active, consumed_at FROM app.bootstrap FOR UPDATE
    `)
    if (bootstrap.consumed_at) throw new Problem(409, 'Setup is already complete')
    if (!bootstrap.active || !bootstrap.token_hash || !timingSafeEqual(bootstrap.token_hash, digest(token))) throw rejected()
    const { internalAdapter } = await createAuth(client, authConfig).$context
    const user = await internalAdapter.createUser({ email, name, emailVerified: false })
    await internalAdapter.linkAccount({
      userId: user.id, accountId: user.id, providerId: 'credential', password: hashed,
    })
    await client.query("INSERT INTO app.principal(user_id,role,display_zone) VALUES ($1,'admin',$2)", [user.id,zone])
    await client.query(`UPDATE app.bootstrap SET admin_id=$1, consumed_at=clock_timestamp(),
      token_hash=NULL, expires_at=NULL WHERE singleton`, [user.id])
    await client.query('UPDATE app.settings SET zone=$1 WHERE singleton', [zone])
    await audit(client, user.id, 'setup.claim', 'principal', user.id, {}, requestId)
    return { id: user.id, email, role: 'admin', enabled: true, version: 0 }
  })
}

async function resetToken(client, userId) {
  const token = generateToken()
  await client.query(`INSERT INTO app.password_setup(user_id,token_hash,expires_at)
    VALUES ($1,$2,now()+interval '15 minutes') ON CONFLICT(user_id)
    DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at`, [userId,digest(token)])
  await client.query('DELETE FROM auth.session WHERE user_id=$1', [userId])
  return token
}

// Serialize retries and commit the receipt with the mutation. Never persist a one-use token.
async function issueOnce(pool, actor, request, work) {
  if (!request) return transaction(pool, work)
  const { route, key, body, secret } = request
  if (typeof key !== 'string' || !/^[\w-]{8,128}$/.test(key)) throw invalid()
  const hash = createHmac('sha256', secret).update(JSON.stringify(body)).digest()
  const params = [actor, route, digest(key)]
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [actor + route + key])
    const { rows: [prior] } = await client.query(
      'SELECT resource_id,body_hmac FROM app.idempotency WHERE actor_id=$1 AND route=$2 AND key_digest=$3 AND expires_at>now()', params)
    if (prior) {
      if (!prior.body_hmac.equals(hash)) throw new Problem(409, 'Request key already used')
      return { id: prior.resource_id }
    }
    const result = await work(client)
    await client.query(`INSERT INTO app.idempotency(actor_id,route,key_digest,body_hmac,resource_id,status,expires_at)
      VALUES($1,$2,$3,$4,$5,201,now()+interval '24 hours')
      ON CONFLICT(actor_id,route,key_digest) DO UPDATE SET resource_id=$5,body_hmac=$4,expires_at=excluded.expires_at`,
      [...params,hash,result.id])
    return result
  })
}

export async function issueReset(pool, userId, actor, requestId, { localAdmin = false, request } = {}) {
  const result = await issueOnce(pool, actor, request, async (client) => {
    const { rows: [user] } = await client.query(`
      SELECT user_id, enabled, role FROM app.principal WHERE user_id=$1 FOR UPDATE`, [userId])
    if (!user?.enabled || localAdmin && user.role !== 'admin') throw new Problem(404, 'User unavailable')
    if (localAdmin) {
      const local = await client.query("SELECT 1 FROM auth.account WHERE user_id=$1 AND provider_id='credential'", [userId])
      if (!local.rowCount) throw new Problem(404, 'User unavailable')
    }
    const token = await resetToken(client, userId)
    await audit(client, actor, 'user.reset-issued', 'principal', userId, {}, requestId)
    return { id: userId, token }
  })
  return request ? result : result.token
}

export async function provision(pool, { email, name, role, enabled }, actor, requestId, request) {
  if (enabled !== undefined && enabled !== true) throw invalid()
  email = canonicalEmail(email)
  name = nameInput(name)
  role = roleInput(role)
  return issueOnce(pool, actor, request, async (client) => {
    const { rows: [user] } = await client.query(`INSERT INTO auth."user"(id,email,name)
      VALUES(gen_random_uuid(),$1,$2) ON CONFLICT(email) DO NOTHING RETURNING id,email,name`, [email,name])
    if (!user) throw new Problem(409, 'Email is already assigned')
    await client.query('INSERT INTO app.principal(user_id,role) VALUES($1,$2)', [user.id,role])
    const token = await resetToken(client, user.id)
    await audit(client, actor, 'user.create', 'principal', user.id, { role }, requestId)
    return { ...user, role, enabled: true, version: 0, token }
  })
}

export async function redeemReset(pool, { token, password }, requestId) {
  if (!validToken(token)) throw rejected()
  assertPassphrase(password)
  const tokenDigest = digest(token)
  const { rows: [pending] } = await pool.query(
    'SELECT user_id FROM app.password_setup WHERE token_hash=$1 AND expires_at>clock_timestamp()', [tokenDigest],
  )
  if (!pending) throw rejected()
  const hashed = await hashPassword(password)
  await transaction(pool, async (client) => {
    // Keep the same lock order as provisioning/reset/disable: principal before token.
    const { rows: [principal] } = await client.query('SELECT enabled FROM app.principal WHERE user_id=$1 FOR UPDATE', [pending.user_id])
    if (!principal?.enabled) throw rejected()
    const { rowCount } = await client.query(`DELETE FROM app.password_setup
      WHERE user_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp()`, [pending.user_id,tokenDigest])
    if (!rowCount) throw rejected()
    await client.query(`INSERT INTO auth.account(id,account_id,provider_id,user_id,password)
      VALUES(gen_random_uuid(),$1::uuid::text,'credential',$1,$2) ON CONFLICT(provider_id,account_id)
      DO UPDATE SET password=excluded.password, updated_at=clock_timestamp()`, [pending.user_id,hashed])
    await client.query('DELETE FROM auth.session WHERE user_id=$1', [pending.user_id])
    await audit(client, pending.user_id, 'user.password-set', 'principal', pending.user_id, {}, requestId)
  })
}

export async function setPrincipal(pool, userId, body, actor, requestId, version) {
  if (typeof body.enabled !== 'boolean') throw invalid()
  if (body.role !== undefined) roleInput(body.role)
  return transaction(pool, async (client) => {
    // Serialize role/enable changes so two admins cannot simultaneously remove the last one.
    await client.query('SELECT singleton FROM app.settings WHERE singleton FOR UPDATE')
    const { rows: [old] } = await client.query('SELECT enabled,role,version FROM app.principal WHERE user_id=$1 FOR UPDATE', [userId])
    if (!old) throw new Problem(404, 'User unavailable')
    if (old.version !== version) throw new Problem(412, 'Version mismatch')
    const role = body.role ?? old.role
    const { rows: [updated] } = await client.query(`UPDATE app.principal
      SET enabled=$2,role=$3,version=version+1,updated_at=now() WHERE user_id=$1
      RETURNING user_id AS id, role, enabled, version`, [userId, body.enabled, role])
    const { rowCount } = await client.query(`SELECT 1 FROM app.principal p JOIN auth.account a USING(user_id)
      WHERE p.enabled AND p.role='admin' AND a.provider_id='credential' AND a.password IS NOT NULL LIMIT 1`)
    if (!rowCount) throw new Problem(409, 'Keep an active local administrator')
    if (old.role !== role || old.enabled !== body.enabled) {
      await client.query('DELETE FROM auth.session WHERE user_id=$1', [userId])
      if (!body.enabled) await client.query('DELETE FROM app.password_setup WHERE user_id=$1', [userId])
      await client.query('UPDATE app.api_token SET revoked_at=now() WHERE owner_id=$1 AND revoked_at IS NULL', [userId])
    }
    await audit(client, actor, 'user.update', 'principal', userId, { role, enabled: body.enabled }, requestId)
    const { rows: [user] } = await client.query('SELECT email FROM auth."user" WHERE id=$1', [userId])
    return { ...updated, email: user.email }
  })
}
