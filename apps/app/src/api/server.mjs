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
import rateLimit from '@fastify/rate-limit'
import { audit, canonicalEmail, claim, issueReset, provision, redeemReset, setPrincipal } from '../auth/accounts.mjs'
import { createAuth, forwardAuth } from '../auth/adapter.mjs'
import { authorize, requireOrigin, throttle } from '../auth/session.mjs'
import { invalid, Problem, sendProblem } from './problem.mjs'
import { readSettings, updateSettings } from './settings.mjs'
import { catalogRoutes, page } from './catalog.mjs'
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
  // Bound pre-authentication work on the direct peer; never trust forwarded IP headers.
  await server.register(rateLimit, {
    global: true, max: 6000, timeWindow: 60_000, cache: 2048,
    errorResponseBuilder: () => new Problem(429, 'Try again later'),
  })
  const readLimit = throttle({ limit: config.requestLimits?.read ?? 120, windowMs: 60_000 })
  const writeLimit = throttle({ limit: config.requestLimits?.write ?? 30, windowMs: 60_000 })
  const auth = createAuth(pool, config)
  const guarded = (permission, handler, options) => async (request, reply) => {
    const reserve = ['GET', 'HEAD'].includes(request.method) ? readLimit : writeLimit
    const token = request.headers.authorization !== undefined
    const principal = token
      ? await bearer(pool, config, request, permission, reserve)
      : await authorize(pool, auth, config, request, permission, options)
    if (!token) reserve(principal.id)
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
  server.setNotFoundHandler({ preHandler: server.rateLimit() },
    (_request, reply) => sendProblem(reply, 404, 'Resource unavailable'))
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof Problem) {
      if (error.retryAfter) reply.header('retry-after', String(error.retryAfter))
      return sendProblem(reply, error.status, error.message)
    }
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
  eventRoute(server, pool, config.origin,
    req => authorize(pool, auth, config, req, 'read', { background: true }),
    actor => readLimit(actor.id))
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
  const version = (req) => {
    const value = req.headers['if-match']
    if (!value) throw new Problem(428, 'Version required')
    if (!/^"(0|[1-9]\d{0,14})"$/.test(value)) throw new Problem(412, 'Version mismatch')
    return Number(value.slice(1,-1))
  }
  const tagged = async (reply, result) => {
    const data = await result
    reply.header('etag', '"' + data.version + '"')
    return data
  }
  const receipt = (req, route) => ({
    route, key: req.headers['idempotency-key'], body: req.body ?? {}, secret: config.secret,
  })
  server.get('/api/v1/settings', guarded('admin', (_, reply) => tagged(reply, readSettings(pool, config))))
  server.put('/api/v1/settings', guarded('admin', (request, reply, principal) =>
    tagged(reply, updateSettings(pool, config, input(request), principal.id, request.id, version(request))), sensitive))
  const users = `SELECT u.id,u.name,u.email,p.role,p.enabled,p.version
      FROM auth."user" u JOIN app.principal p ON p.user_id=u.id`
  server.get('/api/v1/users', guarded('admin', (request, _, actor) =>
    page(request, actor, config.secret, async (_, limit, offset) =>
      (await pool.query(users + ' ORDER BY u.id LIMIT $1 OFFSET $2', [limit, offset])).rows)))
  server.post('/api/v1/users', guarded('admin', async (request, reply, principal) => {
    const body = input(request)
    if (Object.keys(body).some(k => !['email','name','role','enabled'].includes(k))) throw invalid()
    const view = await provision(pool, body, principal.id, request.id, receipt(request, '/api/v1/users'))
    return reply.code(201).header('location', '/api/v1/users/' + view.id).send(view)
  }, sensitive))
  server.get('/api/v1/users/:id', guarded('admin', async (request, reply) => {
    const { rows: [user] } = await pool.query(users + ' WHERE u.id=$1', [uuid(request.params.id)])
    if (!user) throw new Problem(404, 'User unavailable')
    return tagged(reply, user)
  }))
  server.put('/api/v1/users/:id', guarded('admin', (request, reply, principal) => {
    const data = input(request)
    if (!data.role || Object.keys(data).some(k => !['enabled','role'].includes(k))) throw invalid()
    return tagged(reply, setPrincipal(pool, uuid(request.params.id), data, principal.id, request.id, version(request)))
  }, sensitive))
  server.delete('/api/v1/users/:id', guarded('admin', async (request, reply, principal) => {
    const id = uuid(request.params.id)
    await setPrincipal(pool, id, { enabled: false }, principal.id, request.id, version(request))
    return reply.code(204).send()
  }, sensitive))
  server.post('/api/v1/users/:id/reset', guarded('admin', async (request, reply, principal) => {
    const id = uuid(request.params.id)
    const path = '/api/v1/users/' + id
    const result = await issueReset(pool, id, principal.id, request.id, { request: receipt(request, path + '/reset') })
    return reply.code(201).header('location', path).send(result)
  }, sensitive))
  server.get('/api/v1/audit', guarded('admin', (request, _, actor) =>
    page(request, actor, config.secret, async ({from, to}, limit, offset) => {
      for (const date of [from, to]) {
        if (date !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(date)
          || !Number.isFinite(Date.parse(date)) || date.startsWith('0000')
          || new Date(date.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10) !== date.slice(0,10))) throw invalid()
      }
      if (from && to && Date.parse(from) >= Date.parse(to)) throw invalid()
      const { rows } = await pool.query(`SELECT id, actor_id AS "actorId", request_id AS "requestId", action, target_type AS "targetType",
        target_id AS "targetId", occurred_at AS "occurredAt", sanitized_diff AS "changes"
        FROM app.audit WHERE ($1::timestamptz IS NULL OR occurred_at >= $1)
        AND ($2::timestamptz IS NULL OR occurred_at < $2)
        ORDER BY occurred_at DESC,id DESC LIMIT $3 OFFSET $4`, [from, to, limit, offset])
      return rows
    }, ['from', 'to'])))

  return server
}
