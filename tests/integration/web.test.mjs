import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { database, migrate, transaction } from '../../packages/db/src/index.mjs'
import { verifyAuthSchema } from '../../apps/app/src/auth/schema.mjs'
import { buildServer } from '../../apps/app/src/api/server.mjs'
import { keyring, open, seal, rotateChannels } from '../../apps/app/src/notifications/secrets.mjs'

const connect = (role) => database(dsn(role))
const dsn = (role) => `postgresql://${role}:fixture-only@postgres/statusrook_web`
const origin = 'https://statusrook.example.test'
const secret = randomBytes(32).toString('hex')
const password = 'Synthetic user fixture passphrase'
const newPassword = 'Another synthetic fixture passphrase'
const run = promisify(execFile)

test('the app shell and identity lifecycle use isolated PostgreSQL', { timeout: 60_000 }, async (t) => {
  const pool = connect('statusrook_app')
  const owner = connect('statusrook_owner')
  const config = { origin, secret, development: false, pollFloor: 300, pauseDelivery: true }
  let server = await buildServer(pool, config)
  const workspace = await mkdtemp(join(tmpdir(), 'statusrook-test-'))
  const dbFile = join(workspace, 'database-url')
  await writeFile(dbFile, dsn('statusrook_app'), { mode: 0o600 })
  t.after(async () => {
    await server.close()
    await Promise.all([pool.end(), owner.end()])
    await rm(workspace, { recursive: true })
  })

  const host = (command, args = [], extra = {}) => run(process.execPath,
    ['apps/app/src/cli/host.mjs', command, ...args], {
      env: { PATH: process.env.PATH, APP_DB_URL_FILE: dbFile, ...extra },
    })
  const req = (method, url, { body, session, requestOrigin = origin, headers = {}, remoteAddress } = {}) =>
    server.inject({
      method, url, payload: body, remoteAddress,
      headers: {
        origin: requestOrigin,
        ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrfToken } : {}),
        ...headers,
      },
    })
  async function login(email, pass = password) {
    const result = await req('POST', '/api/auth/sign-in/email', { body: { email, password: pass } })
    assert.equal(result.statusCode, 200, 'fixture login')
    assert.deepEqual(result.json(), { ok: true })
    const cookies = result.headers['set-cookie']
    assert.ok(Array.isArray(cookies) && cookies.length >= 2)
    const signed = cookies.find((entry) => entry.startsWith('__Host-statusrook='))
    assert.match(signed, /; Secure(?:;|$)/)
    assert.match(signed, /; HttpOnly(?:;|$)/)
    const cookie = signed.split(';')[0]
    const response = await req('GET', '/api/v1/session', { headers: { cookie } })
    assert.equal(response.statusCode, 200)
    return { cookie, ...response.json() }
  }

  assert.equal((await req('GET', '/api/v1/live')).statusCode, 200)
  assert.deepEqual((await req('GET', '/api/v1/ready')).json(), { ok: false })
  await migrate(owner)
  await verifyAuthSchema(pool)
  assert.deepEqual((await req('GET', '/api/v1/ready')).json(), { ok: true })

  await t.test('one origin serves shell, assets and problem responses', async () => {
    const home = await req('GET', '/')
    assert.equal(home.statusCode, 200)
    assert.match(home.headers['content-security-policy'], /script-src 'self'/)
    const assets = [...home.body.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(assets, ['/assets/statusrook.css','/assets/statusrook.js','/'])
    for (const path of assets) assert.equal((await req('GET', path)).statusCode, 200)
    const miss = await req('GET', '/api/v1/missing')
    assert.equal(miss.statusCode, 404)
    assert.match(miss.headers['content-type'], /application\/problem\+json/)
    assert.equal((await req('POST', '/api/auth/sign-up/email', { body: {} })).statusCode, 404)
  })

  const adminEmail = 'admin@example.test'
  let admin
  await t.test('host claim and offline recovery stay single-use', async () => {
    assert.deepEqual((await req('GET', '/api/v1/setup')).json(), { claimed: false })
    const initialToken = (await host('setup-token')).stdout.trim()
    const claimBody = { email: adminEmail, name: 'Pilot Admin', zone: 'UTC', password, token: initialToken }
    await owner.query("UPDATE app.bootstrap SET expires_at=now()-interval '1 second'")
    assert.equal((await req('POST','/api/v1/setup',{body: claimBody})).statusCode, 403)
    const freshToken = (await host('setup-token')).stdout.trim()
    const answers = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      req('POST', '/api/v1/setup', {
        body: { ...claimBody, token: freshToken },
        remoteAddress: '127.0.0.' + (index+2),
      })))
    assert.equal(answers.filter((answer) => answer.statusCode === 201).length, 1)
    assert.ok(answers.every((answer) => [201, 409, 429].includes(answer.statusCode)), 'race statuses are bounded')
    const replay = await req('POST', '/api/v1/setup', { body: { ...claimBody, token: freshToken }, remoteAddress: '127.0.0.50' })
    assert.equal(replay.statusCode, 409)
    admin = await login(adminEmail)
    const reset = (await host('reset-admin', [admin.id])).stdout.trim()
    assert.equal((await req('GET','/api/v1/session',{session:admin})).statusCode,401)
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:reset,password:newPassword}})).statusCode,204)
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:reset,password}})).statusCode,403)
    admin = await login(adminEmail, newPassword)
  })

  await t.test('RBAC, CSRF, forwarding headers, expiry, settings and user lifecycle', async () => {
    const people = {}
    for (const role of ['viewer','operator']) {
      const email = role + '@example.test'
      const created = await req('POST','/api/v1/users',{session:admin,body:{name:role,role,email}})
      assert.equal(created.statusCode,201)
      const { token, id } = created.json()
      assert.equal((await req('POST','/api/v1/password-setup',{body:{token,password},remoteAddress:'127.0.0.70'})).statusCode,204)
      people[role] = await login(email)
      assert.equal(people[role].id,id)
      assert.equal((await req('GET','/api/v1/overview',{session:people[role]})).statusCode,200)
      assert.equal((await req('GET','/api/v1/settings',{session:people[role]})).statusCode,403)
    }
    assert.equal((await req('GET','/api/v1/health',{session:people.viewer})).statusCode,403)
    assert.equal((await req('GET','/api/v1/health',{session:people.operator})).statusCode,200)
    assert.equal((await req('GET','/api/v1/health',{session:admin})).statusCode,200)
    const canary = 'Synthetic canary instance name'
    const values = { name: canary, zone:'America/Chicago', retentionDays:90, intervalFloorSeconds:300, deliveryPaused:true }
    const writeSettings = (overrides) => req('PUT','/api/v1/settings',{session:admin,body:values,...overrides})
    assert.equal((await writeSettings({requestOrigin:'https://different.example.test',headers:{
      'x-forwarded-host':'statusrook.example.test','x-forwarded-for':'127.0.0.1','x-forwarded-proto':'https',
    }})).statusCode,403)
    assert.equal((await writeSettings({headers:{'x-csrf-token':people.viewer.csrfToken}})).statusCode,403)
    assert.equal((await writeSettings({body:{...values,intervalFloorSeconds:60}})).statusCode,400)
    assert.equal((await writeSettings({body:{...values,deliveryPaused:false}})).statusCode,400)
    assert.equal((await writeSettings({body:{...values,zone:'Not/A_Time_Zone'}})).statusCode,400)
    const updated = await writeSettings()
    assert.equal(updated.statusCode,200)
    assert.equal((await writeSettings({headers:{'if-match':'"0"'}})).statusCode,409)
    const disable = (id, role) => req('PUT','/api/v1/users/'+id,{session:admin,body:{enabled:false,role}})
    assert.equal((await disable(admin.id,'admin')).statusCode,409)
    assert.equal((await disable(people.viewer.id,'viewer')).statusCode,200)
    assert.equal((await req('GET','/api/v1/session',{session:people.viewer})).statusCode,401)
    assert.notEqual((await req('POST','/api/auth/sign-in/email',{body:{email:'viewer@example.test',password}})).statusCode,200)

    const issued = await req('POST','/api/v1/users/'+people.operator.id+'/reset',{session:admin,body:{}})
    assert.equal(issued.statusCode,201)
    await owner.query("UPDATE app.password_setup SET expires_at=now()-interval '1 second' WHERE user_id=$1",[people.operator.id])
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:issued.json().token,password},remoteAddress:'127.0.0.70'})).statusCode,403)
    const operator = await login('operator@example.test')
    await owner.query("UPDATE auth.session SET last_activity_at=now()-interval '31 minutes' WHERE user_id=$1",[operator.id])
    assert.equal((await req('GET','/api/v1/session',{session:operator})).statusCode,401)
    const absolute = await login('operator@example.test')
    await owner.query("UPDATE auth.session SET created_at=now()-interval '13 hours' WHERE user_id=$1",[absolute.id])
    assert.equal((await req('GET','/api/v1/session',{session:absolute})).statusCode,401)

    await server.close()
    server = await buildServer(pool,config)
    const persisted = await req('GET','/api/v1/settings',{session:admin})
    assert.equal(persisted.json().name,canary)
    const audit = await req('GET','/api/v1/audit',{session:admin})
    assert.ok(audit.json().items.some((entry) => entry.action === 'settings.update'))
    for (const sensitive of [canary,password,newPassword,issued.json().token]) assert.ok(!audit.body.includes(sensitive))
    assert.equal((await req('POST','/api/auth/sign-out',{session:admin,body:{}})).statusCode,200)
    assert.equal((await req('GET','/api/v1/session',{session:admin})).statusCode,401)
  })

  await t.test('channel secret encryption rejects tampering and rotates in stages without logs', async () => {
    const keys = { old:randomBytes(32).toString('base64'), current:randomBytes(32).toString('base64') }
    const first = keyring({active:'old',keys:{old:keys.old}})
    const stage = keyring({active:'current',keys})
    const id = randomUUID()
    const value = {signingKey:'fixture-canary-private-content'}
    const wrapped = seal(id,value,first)
    assert.deepEqual(open(id,wrapped,first),value)
    assert.throws(() => open(randomUUID(),wrapped,first), /could not be opened/)
    const changed = Buffer.from(wrapped.ciphertext)
    changed[changed.length-1] ^= 1
    assert.throws(() => open(id,{...wrapped,ciphertext:changed},first), /could not be opened/)
    assert.throws(() => open(id,wrapped,keyring({active:'old',keys:{old:randomBytes(32).toString('base64')}})), /could not be opened/)
    await pool.query(`INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config)
      VALUES($1,'webhook','Fixture',$2,$3,$4)`, [id,wrapped.keyId,wrapped.nonce,wrapped.ciphertext])
    const mounted = join(workspace,'keyring')
    await writeFile(mounted, JSON.stringify({active:'current',keys}),{mode:0o600})
    const rotated = await host('rotate-keys',[],{KEYRING_FILE:mounted})
    assert.equal(rotated.stdout.trim(),'1')
    assert.ok(!(rotated.stdout+rotated.stderr).includes(value.signingKey))
    const {rows:[record]} = await pool.query(`SELECT key_id AS "keyId",nonce,encrypted_config AS ciphertext
      FROM app.channel WHERE id=$1`, [id])
    assert.deepEqual(open(id,record,keyring({active:'current',keys:{current:keys.current}})),value)
    assert.equal(await transaction(pool,(client) => rotateChannels(client,stage)),0)
  })
})
