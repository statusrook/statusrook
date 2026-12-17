import { bearer, tokenRoutes } from './tokens.mjs'
import { reportRoutes } from './reports.mjs'
import { identityRoutes } from './identity.mjs'
import { oidcRoutes } from '../auth/oidc.mjs'
import { notificationRoutes } from './notifications.mjs'
import { incidentRoutes } from './incidents.mjs'
import { readFile } from 'node:fs/promises'
import { eventRoute } from './events.mjs'
import { transaction, ready } from '@statusrook/db'
import Fastify from 'fastify'
import { audit, canonicalEmail, claim, issueReset, provision, redeemReset, setPrincipal } from '../auth/accounts.mjs'
import { createAuth, forwardAuth } from '../auth/adapter.mjs'
import { authorize, requireOrigin, throttle } from '../auth/session.mjs'
import { invalid, Problem, sendProblem } from './problem.mjs'
import { readSettings, updateSettings } from './settings.mjs'
import { catalogRoutes } from './catalog.mjs'
import { health, overview } from './evidence.mjs'

const staticFiles = [
  ['/assets/reports.js', 'reports.js', 'text/javascript; charset=utf-8'],
  ['/assets/report-csv.js', 'report-csv.js', 'text/javascript; charset=utf-8'],
  ['/assets/notifications.js', 'notifications.js', 'text/javascript; charset=utf-8'],
  ['/assets/catalog.js', 'catalog.js', 'text/javascript; charset=utf-8'],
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
    const principal = request.headers.authorization !== undefined
      ? await bearer(pool, config, request, permission)
      : await authorize(pool, auth, config, request, permission, options)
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
  const issuer = await oidcRoutes(server, pool, config)
  if (issuer) identityRoutes(server, pool, guarded, issuer, uuid)
  server.get('/api/v1/live', async () => ({ ok: true }))
  server.get('/api/v1/ready', async (_request, reply) => (await ready(pool))
    ? { ok: true } : reply.code(503).send({ ok: false }))
  server.get('/api/v1/setup', async () => {
    const { rows: [state] } = await pool.query('SELECT consumed_at IS NOT NULL AS claimed FROM app.bootstrap')
    return config.oidcFile ? { ...state, oidc: true } : state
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
  eventRoute(server, pool, config.origin, req => authorize(pool, auth, config, req, 'read', { background: true }))
  server.get('/api/v1/session', guarded('read', async (_request, _reply, principal) => {
    if (principal.role !== 'admin') return principal
    const { rows: [setup] } = await pool.query(`SELECT CASE WHEN EXISTS(SELECT FROM watch.monitor)
      THEN 'complete' WHEN smtp_skipped_at IS NULL THEN 'smtp' ELSE 'provider' END AS step,
      zone FROM app.bootstrap CROSS JOIN app.settings`)
    return { ...principal, setup: { ...setup, origin: config.origin } }
  }))
  server.post('/api/v1/setup/skip-smtp', guarded('admin', async (request, reply, principal) => {
    if (Object.keys(input(request)).length) throw invalid()
    await transaction(pool, async db => {
      const result = await db.query('UPDATE app.bootstrap SET smtp_skipped_at=now() WHERE smtp_skipped_at IS NULL AND consumed_at IS NOT NULL')
      if (result.rowCount) await audit(db, principal.id, 'setup.skip-smtp', 'principal', principal.id, {}, request.id)
    })
    return reply.code(204).send()
  }, { write: true }))
  tokenRoutes(server, pool, guarded, config, uuid)
  catalogRoutes(server, pool, guarded, config)
  reportRoutes(server, pool, guarded)
  incidentRoutes(server, pool, guarded, config)
  notificationRoutes(server, pool, guarded, config)
  server.get('/api/v1/overview', guarded('read', () => overview(pool)))
  server.get('/api/v1/health', guarded('operate', () => health(pool)))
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
