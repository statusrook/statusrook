import { readFile } from 'node:fs/promises'
import { ready } from '@statusrook/db'
import Fastify from 'fastify'
import { canonicalEmail, claim, issueReset, provision, redeemReset, setPrincipal } from '../auth/accounts.mjs'
import { createAuth, forwardAuth } from '../auth/adapter.mjs'
import { authorize, requireOrigin, throttle } from '../auth/session.mjs'
import { invalid, Problem, sendProblem } from './problem.mjs'
import { readSettings, updateSettings } from './settings.mjs'

const staticFiles = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/assets/statusrook.css', 'statusrook.css', 'text/css; charset=utf-8'],
  ['/assets/statusrook.js', 'statusrook.js', 'text/javascript; charset=utf-8'],
]
const uuid = (input) => {
  if (typeof input !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input)) throw invalid()
  return input
}
const input = (request) => {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) throw invalid()
  return request.body
}

export async function buildServer(pool, config) {
  const server = Fastify({ logger: false, trustProxy: false, bodyLimit: 32 * 1024 })
  const auth = createAuth(pool, config)
  const guarded = (permission, handler, options) => async (request, reply) => {
    const principal = await authorize(pool, auth, config, request, permission, options)
    return handler(request, reply, principal)
  }
  const sensitive = { write: true, recent: true }
  const claimPeerLimit = throttle({ limit: 5, windowMs: 900_000 })
  const claimGlobalLimit = throttle({ limit: 48, windowMs: 900_000 })
  const resetLimit = throttle({ limit: 5, windowMs: 900_000 })
  const loginLimit = throttle({ limit: 5, windowMs: 900_000 })
  const loginPeerLimit = throttle({ limit: 40, windowMs: 900_000 })

  server.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store')
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    if (!config.development) reply.header('strict-transport-security', 'max-age=31536000')
    return payload
  })
  server.setNotFoundHandler((_request, reply) => sendProblem(reply, 404, 'Resource unavailable'))
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof Problem) return sendProblem(reply, error.status, error.message)
    if (error.statusCode === 413) return sendProblem(reply, 413, 'Request too large')
    if (error.statusCode === 415) return sendProblem(reply, 415, 'Unsupported content type')
    if (error.statusCode === 400) return sendProblem(reply, 400, 'Invalid request')
    server.log.error('Request failed')
    return sendProblem(reply, 500, 'Request failed')
  })

  for (const [route, name, type] of staticFiles) {
    const contents = await readFile(new URL('../web/' + name, import.meta.url))
    server.get(route, async (_request, reply) => reply.type(type).send(contents))
  }
  server.get('/api/v1/live', async () => ({ ok: true }))
  server.get('/api/v1/ready', async (_request, reply) => (await ready(pool))
    ? { ok: true } : reply.code(503).send({ ok: false }))
  server.get('/api/v1/setup', async () => {
    const { rows: [state] } = await pool.query('SELECT consumed_at IS NOT NULL AS claimed FROM app.bootstrap')
    return state
  })
  server.post('/api/v1/setup', async (request, reply) => {
    requireOrigin(request, config.origin)
    claimGlobalLimit('setup')
    claimPeerLimit(request.ip)
    const actor = await claim(pool, config, input(request), request.id)
    return reply.code(201).header('location', '/api/v1/users/' + actor.id).send(actor)
  })
  server.post('/api/v1/password-setup', async (request, reply) => {
    requireOrigin(request, config.origin)
    resetLimit(request.ip)
    await redeemReset(pool, input(request), request.id)
    return reply.code(204).send()
  })
  server.post('/api/auth/sign-in/email', async (request, reply) => {
    requireOrigin(request, config.origin)
    const body = input(request)
    const email = canonicalEmail(body.email)
    if (typeof body.password !== 'string' || body.password.length > 256) throw invalid()
    loginPeerLimit(request.ip)
    loginLimit(email)
    request.body = { email, password: body.password, rememberMe: false }
    return forwardAuth(auth, config.origin, request, reply)
  })
  server.post('/api/auth/sign-out', guarded('read',
    (request, reply) => forwardAuth(auth, config.origin, request, reply), { write: true }))
  server.get('/api/v1/session', guarded('read', (_request, _reply, principal) => principal))
  server.get('/api/v1/overview', guarded('read', async () => {
    const { rows: [{ sequence }] } = await pool.query('SELECT last_event::text AS sequence FROM facts.counter')
    return { asOfSeq: sequence, items: [] }
  }))
  server.get('/api/v1/health', guarded('operate', async () => {
    const { rows: [heartbeat] } = await pool.query('SELECT seen_at AS "lastHeartbeat" FROM ingest.heartbeat ORDER BY seen_at DESC LIMIT 1')
    return { build: 'foundation', lastHeartbeat: heartbeat?.lastHeartbeat ?? null, queueAgeSeconds: 0, overdue: 0, sources: [] }
  }))
  server.get('/api/v1/settings', guarded('admin', () => readSettings(pool, config)))
  server.put('/api/v1/settings', guarded('admin', (request, _reply, principal) => {
    const match = request.headers['if-match']
    if (match !== undefined && !/^"\d{1,9}"$/.test(match)) throw invalid()
    return updateSettings(pool, config, input(request), principal.id, request.id,
      match === undefined ? undefined : Number(match.slice(1, -1)))
  }, sensitive))
  server.get('/api/v1/users', guarded('admin', async (request) => {
    const cursor = request.query?.cursor ? uuid(request.query.cursor) : null
    const { rows } = await pool.query(`
      SELECT u.id,u.name,u.email,p.role,p.enabled,p.version
      FROM auth."user" u JOIN app.principal p ON p.user_id=u.id
      WHERE ($1::uuid IS NULL OR u.id > $1) ORDER BY u.id LIMIT 101`, [cursor])
    return { items: rows.slice(0, 100), nextCursor: rows.length > 100 ? rows[99].id : null }
  }))
  server.post('/api/v1/users', guarded('admin', async (request, reply, principal) => {
    const view = await provision(pool, input(request), principal.id, request.id)
    return reply.code(201).header('location', '/api/v1/users/' + view.id).send(view)
  }, sensitive))
  server.get('/api/v1/users/:id', guarded('admin', async (request) => {
    const { rows: [user] } = await pool.query(`SELECT u.id,u.name,u.email,p.role,p.enabled,p.version
      FROM auth."user" u JOIN app.principal p ON p.user_id=u.id WHERE u.id=$1`, [uuid(request.params.id)])
    if (!user) throw new Problem(404, 'User unavailable')
    return user
  }))
  server.put('/api/v1/users/:id', guarded('admin', (request, _reply, principal) =>
    setPrincipal(pool, uuid(request.params.id), input(request), principal.id, request.id), sensitive))
  server.delete('/api/v1/users/:id', guarded('admin', async (request, reply, principal) => {
    const id = uuid(request.params.id)
    await setPrincipal(pool, id, { enabled: false }, principal.id, request.id)
    return reply.code(204).send()
  }, sensitive))
  server.post('/api/v1/users/:id/reset', guarded('admin', async (request, reply, principal) => {
    const token = await issueReset(pool, uuid(request.params.id), principal.id, request.id)
    return reply.code(201).send({ id: request.params.id, token })
  }, sensitive))
  server.get('/api/v1/audit', guarded('admin', async () => {
    const { rows } = await pool.query(`SELECT id, actor_id AS "actorId", request_id AS "requestId", action, target_type AS "targetType",
      target_id AS "targetId", occurred_at AS "occurredAt", sanitized_diff AS "changes"
      FROM app.audit ORDER BY occurred_at DESC,id DESC LIMIT 100`)
    return { items: rows, nextCursor: null }
  }))
  return server
}
