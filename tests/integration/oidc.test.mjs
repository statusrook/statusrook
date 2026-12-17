import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import test from 'node:test'
import { database, migrate } from '../../packages/db/src/index.mjs'
import { buildServer } from '../../apps/app/src/api/server.mjs'

test('OIDC code exchange, rotation, replay, collision and local session boundaries', async t => {
  const origin = 'https://app.example.org', issuer = 'https://issuer.example.org'
  const oidcFile = '/tmp/' + randomUUID()
  const settings = { issuer, clientId: 'client', secret: randomBytes(32).toString('hex'),
    token: issuer + '/token', authorization: issuer + '/authorize', jwks: issuer + '/keys' }
  await writeFile(oidcFile, JSON.stringify(settings), { mode: 0o600 })
  const connect = role => database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook_oidc')
  const pool = connect('app'), owner = connect('owner')
  const id = randomUUID()
  const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
  let keys = pair(), kid = 'a', reads = 0, exchanges = 0, params, overrides, signer
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  async function oidcRequest(url, options) {
    if (url === settings.jwks) {
      reads++
      return { keys: [{ kid, ...keys.publicKey.export({ format: 'jwk' }) }] }
    }
    exchanges++
    assert.equal(url, settings.token)
    assert.equal(options.body.get('code'), 'fixture')
    assert.equal(options.body.get('redirect_uri'), params.get('redirect_uri'))
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), params.get('code_challenge'))
    const now = Math.floor(Date.now()/1000)
    const claims = { iss: issuer, aud: 'client', sub: 'one', nonce: params.get('nonce'), iat: now, exp: now + 120,
      email: 'one@example.org', ...overrides }
    const data = encode({ alg: 'RS256', kid }) + '.' + encode(claims)
    return { id_token: data + '.' + sign('sha256', Buffer.from(data), signer ?? keys.privateKey).toString('base64url') }
  }
  const server = await buildServer(pool, { origin, secret: randomBytes(32).toString('hex'), oidcFile, oidcRequest })
  t.after(async () => {
    await server.close()
    await Promise.all([pool.end(), owner.end(), unlink(oidcFile)])
  })
  await migrate(owner)
  await owner.query(`INSERT INTO auth."user"(id,email,name) VALUES ($1,'one@example.org','One'),
    (gen_random_uuid(),'other@example.org','Other')`, [id])
  await owner.query("INSERT INTO app.principal(user_id,role) VALUES($1,'viewer')", [id])
  await owner.query("INSERT INTO app.identity_grant(issuer,subject,user_id) VALUES($1,'one',$2)", [issuer,id])
  const start = async () => {
    const response = await server.inject('/api/auth/oidc/start')
    assert.equal(response.statusCode, 302)
    params = new URL(response.headers.location).searchParams
    assert.equal(params.get('redirect_uri'), origin + '/api/auth/oidc/callback')
    assert.equal(params.get('response_type'), 'code')
    const cookie = response.headers['set-cookie'].split(';')[0]
    return { url: '/api/auth/oidc/callback?code=fixture&state=' + params.get('state'), headers: { cookie } }
  }
  const first = await start()
  assert.equal((await server.inject(first.url)).statusCode, 401)
  assert.equal(exchanges, 0)
  const success = await server.inject(first)
  assert.equal(success.statusCode, 302, success.payload)
  const cookie = success.headers['set-cookie'].find(c => c.startsWith('__Host-statusrook=')).split(';')[0]
  const session = await server.inject({ url: '/api/v1/session', headers: { cookie } })
  assert.equal(session.json().id, id)
  assert.equal((await server.inject(first)).statusCode, 401)
  assert.equal(exchanges, 1)
  keys = pair()
  kid = 'b'
  assert.equal((await server.inject(await start())).statusCode, 302)
  assert.equal(reads, 2)
  for (overrides of [{ iss: 'https://wrong.example.org' }, { aud: 'other' }, { sub: 'unbound' },
    { email: 'other@example.org' }, { nonce: 'wrong' }, { exp: 1 }, { iat: 1 }, { azp: 'other' },
    { aud: ['client','other'] }]) assert.equal((await server.inject(await start())).statusCode, 401)
  overrides = {}
  signer = pair().privateKey
  assert.equal((await server.inject(await start())).statusCode, 401)
  assert.equal(reads, 3)
  signer = undefined
  await owner.query('UPDATE app.principal SET enabled=false')
  assert.equal((await server.inject(await start())).statusCode, 401)
  assert.equal((await pool.query('SELECT FROM auth.session')).rowCount, 2)
})
