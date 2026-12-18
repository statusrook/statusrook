import { createHash, createHmac, randomBytes } from 'node:crypto'
import { transaction } from '@statusrook/db'
import { audit } from '../auth/accounts.mjs'
import { invalid, Problem } from './problem.mjs'
import { page } from './catalog.mjs'

const routes = new Map([
  ['/api/v1/overview', 'status:read'],
  ['/api/v1/providers', 'catalog:read'],
  ['/api/v1/providers/:id', 'catalog:read'],
  ['/api/v1/incidents', 'history:read'],
  ['/api/v1/incidents/:id', 'history:read'],
  ['/api/v1/incidents/:id/revisions', 'history:read'],
  ['/api/v1/reports', 'reports:read'],
])
const scopes = new Set(routes.values())
const digest = (value) => createHash('sha256').update(value).digest()
const select =
  'SELECT id,prefix,scopes,expires_at AS "expiresAt" FROM app.api_token WHERE owner_id=$1 AND revoked_at IS NULL'
const etag = (id) => '"' + id + '"'

export async function bearer(pool, config, req, permission, reserve) {
  const match = /^Bearer (sr_[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization)
  if (!match || !config.origin.startsWith('https://')) throw new Problem(401, 'Invalid credentials')
  const scope = routes.get(req.routeOptions.url)
  if (permission !== 'read' || req.method !== 'GET' || !scope) throw new Problem(403, 'Permission denied')
  return transaction(pool, async (db) => {
    const {
      rows: [token],
    } = await db.query(
      `SELECT t.id,t.owner_id,t.scopes FROM app.api_token t
      JOIN app.principal p ON p.user_id=t.owner_id WHERE t.digest=$1 AND p.enabled
      AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() FOR UPDATE OF t`,
      [digest(match[1])],
    )
    if (!token) throw new Problem(401, 'Invalid credentials')
    if (!token.scopes.includes(scope)) throw new Problem(403, 'Permission denied')
    reserve(token.owner_id)
    await db.query('UPDATE app.api_token SET last_used_at=clock_timestamp() WHERE id=$1', [token.id])
    await audit(db, token.owner_id, 'token.use', 'token', token.id, { scope }, req.id)
    return { id: token.owner_id, role: 'viewer', permissions: ['read'] }
  })
}

export function tokenRoutes(server, pool, guarded, config, uuid) {
  const path = '/api/v1/tokens'
  const sensitive = { write: true, recent: true }
  server.get(
    path,
    guarded('read', (req, _, actor) =>
      page(
        req,
        actor,
        config.secret,
        async (_, limit, offset) =>
          (await pool.query(select + ' ORDER BY id LIMIT $2 OFFSET $3', [actor.id, limit, offset])).rows,
      ),
    ),
  )
  server.get(
    path + '/:id',
    guarded('read', async (req, reply, actor) => {
      const {
        rows: [token],
      } = await pool.query(select + ' AND id=$2', [actor.id, uuid(req.params.id)])
      if (!token) throw new Problem(404, 'Token unavailable')
      return reply.header('etag', etag(token.id)).send(token)
    }),
  )
  server.post(
    path,
    guarded(
      'read',
      async (req, reply, actor) => {
        if (!config.origin.startsWith('https://')) throw new Problem(403, 'HTTPS required')
        const key = req.headers['idempotency-key']
        const { scopes: requested, expiresAt } = req.body ?? {}
        if (
          typeof key !== 'string' ||
          !/^[\w-]{8,128}$/.test(key) ||
          !Array.isArray(requested) ||
          !requested.length ||
          !requested.every((s) => scopes.has(s)) ||
          new Set(requested).size !== requested.length ||
          Object.keys(req.body).length !== 2 ||
          typeof expiresAt !== 'string' ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(expiresAt)
        )
          throw invalid()
        const expires = Date.parse(expiresAt)
        if (!Number.isFinite(expires) || expires > Date.now() + 90 * 86400000) throw invalid()
        const hash = createHmac('sha256', config.secret)
          .update(JSON.stringify([requested, expiresAt]))
          .digest()
        const result = await transaction(pool, async (db) => {
          const owner = await db.query('SELECT FROM app.principal WHERE user_id=$1 AND enabled FOR UPDATE', [
            actor.id,
          ])
          if (!owner.rowCount) throw new Problem(403, 'Permission denied')
          const params = [actor.id, path, digest(key)]
          const {
            rows: [prior],
          } = await db.query(
            'SELECT resource_id,body_hmac FROM app.idempotency WHERE actor_id=$1 AND route=$2 AND key_digest=$3 AND expires_at>now()',
            params,
          )
          if (prior) {
            if (!prior.body_hmac.equals(hash)) throw new Problem(409, 'Request key already used')
            return { id: prior.resource_id }
          }
          if (expires <= Date.now()) throw invalid()
          const secret = 'sr_' + randomBytes(32).toString('base64url')
          const {
            rows: [{ id }],
          } = await db.query(
            'INSERT INTO app.api_token(owner_id,prefix,digest,scopes,expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
            [actor.id, secret.slice(0, 15), digest(secret), requested, new Date(expires)],
          )
          await db.query(
            `INSERT INTO app.idempotency(actor_id,route,key_digest,body_hmac,resource_id,status,expires_at)
        VALUES($1,$2,$3,$4,$5,201,now()+interval '24 hours')
        ON CONFLICT(actor_id,route,key_digest) DO UPDATE SET body_hmac=$4,resource_id=$5,expires_at=excluded.expires_at`,
            [...params, hash, id],
          )
          await audit(db, actor.id, 'token.issue', 'token', id, { scopes: requested, expiresAt }, req.id)
          return { id, secret }
        })
        return reply
          .code(201)
          .header('location', path + '/' + result.id)
          .send(result)
      },
      sensitive,
    ),
  )
  server.delete(
    path + '/:id',
    guarded(
      'read',
      async (req, reply, actor) => {
        const id = uuid(req.params.id)
        if (!req.headers['if-match']) throw new Problem(428, 'Version required')
        if (req.headers['if-match'] !== etag(id)) throw new Problem(412, 'Version mismatch')
        await transaction(pool, async (db) => {
          const result = await db.query(
            'UPDATE app.api_token SET revoked_at=now() WHERE owner_id=$1 AND id=$2 AND revoked_at IS NULL',
            [actor.id, id],
          )
          if (!result.rowCount) throw new Problem(404, 'Token unavailable')
          await audit(db, actor.id, 'token.revoke', 'token', id, {}, req.id)
        })
        return reply.code(204).send()
      },
      sensitive,
    ),
  )
}
