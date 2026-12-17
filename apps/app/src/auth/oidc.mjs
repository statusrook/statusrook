import { randomBytes, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { transaction } from '@statusrook/db'
import { createAuth } from './adapter.mjs'
import { canonicalEmail, audit } from './accounts.mjs'
import { throttle } from './session.mjs'
import { Problem } from '../api/problem.mjs'

const token = () => randomBytes(32).toString('base64url')
const cookie = '__Host-statusrook-oidc'
const check = ok => { if (!ok) throw new Error('Invalid identity response') }
const encode = s => new URLSearchParams({ v: s }).toString().slice(2)
const callback = '/api/auth/oidc/callback'

export function validateIssuer(config) {
  for (const key of ['issuer','authorization','token','jwks']) {
    const url = new URL(config[key])
    check(typeof config[key] === 'string' && !/[\s\\?#]/.test(config[key]))
    check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash)
  }
  check(typeof config.clientId === 'string' && config.clientId && typeof config.secret === 'string' && config.secret)
  return config
}

async function json(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) })
  check(response.status === 200 && /^application\/(json|jwk-set\+json)\b/i.test(response.headers.get('content-type')))
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    check((size += chunk.length) <= 128 * 1024)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function client(settings, origin, send = json) {
  check(new URL(origin).protocol === 'https:')
  const cfg = validateIssuer(settings)
  const redirect = origin + callback
  const pending = new Map()
  let keys, expires
  async function refresh() {
    const jwks = await send(cfg.jwks)
    check(Array.isArray(jwks.keys) && jwks.keys.length > 0 && jwks.keys.length <= 32)
    keys = createLocalJWKSet(jwks)
    expires = Date.now() + 300000
  }
  async function verify(idToken) {
    const cached = keys && expires > Date.now()
    if (!cached) await refresh()
    const verifyOnce = () => jwtVerify(idToken, keys, {
      algorithms: ['RS256'], issuer: cfg.issuer, audience: cfg.clientId, maxTokenAge: 300,
      requiredClaims: ['sub','iat','exp','nonce'], clockTolerance: 30,
    })
    try { return await verifyOnce() } catch (error) {
      if (!cached || !['ERR_JWKS_NO_MATCHING_KEY','ERR_JWS_SIGNATURE_VERIFICATION_FAILED'].includes(error.code)) throw error
      await refresh()
      return verifyOnce()
    }
  }
  return {
    issuer: cfg.issuer,
    start() {
      for (const [key, value] of pending) if (value.until <= Date.now()) pending.delete(key)
      check(pending.size < 512)
      const state = token(), nonce = token(), verifier = token(), binding = token()
      pending.set(state, { nonce, verifier, binding, until: Date.now() + 300000 })
      const url = new URL(cfg.authorization)
      url.search = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId,
        scope: 'openid email', redirect_uri: redirect, state, nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url') })
      return { binding, url: url.href }
    },
    async complete({ code, state, iss, error }, binding) {
      const flow = pending.get(state)
      check(flow && binding === flow.binding)
      pending.delete(state)
      check(flow.until > Date.now() && error === undefined && typeof code === 'string' && code &&
        (iss === undefined || iss === cfg.issuer))
      const credential = Buffer.from(encode(cfg.clientId) + ':' + encode(cfg.secret)).toString('base64')
      const tokens = await send(cfg.token, { method: 'POST', headers: { authorization: 'Basic ' + credential },
        body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: redirect, code, code_verifier: flow.verifier }) })
      check(!tokens.error && typeof tokens.id_token === 'string')
      const { payload } = await verify(tokens.id_token)
      check(payload.nonce === flow.nonce && typeof payload.sub === 'string' && /^[!-~]{1,255}$/.test(payload.sub))
      check(payload.azp === undefined || payload.azp === cfg.clientId)
      if (Array.isArray(payload.aud)) check(payload.aud.length === 1)
      return { issuer: cfg.issuer, subject: payload.sub, email: payload.email === undefined ? null : canonicalEmail(payload.email) }
    },
  }
}

// Private Better Auth endpoint scoped to one verified, locked principal. Never routed from HTTP.
export function issueSession(pool, config, identity) {
  return transaction(pool, async db => {
    const { rows: [row] } = await db.query(`SELECT p.user_id FROM app.identity_grant g
      JOIN app.principal p USING(user_id) JOIN auth."user" u ON u.id=p.user_id
      WHERE g.issuer=$1 AND g.subject=$2 AND p.enabled AND ($3::text IS NULL OR u.email=$3)
      FOR UPDATE OF g,p,u`, [identity.issuer, identity.subject, identity.email])
    check(row)
    const bridge = createAuthEndpoint('/verified-subject', { method: 'POST' }, async ctx => {
      const adapter = ctx.context.internalAdapter
      const user = await adapter.findUserById(row.user_id)
      const session = await adapter.createSession(row.user_id, true)
      check(session && user)
      await setSessionCookie(ctx, { user, session }, true)
      return ctx.json({ ok: true })
    })
    const auth = createAuth(db, config, [{ id: 'verified-subject', endpoints: { bridge } }])
    const response = await auth.api.bridge({ asResponse: true })
    const cookies = response.headers.getSetCookie()
    check(response.ok && cookies.length)
    await audit(db, row.user_id, 'oidc-login', 'principal', row.user_id)
    return cookies
  })
}

export async function oidcRoutes(server, pool, config) {
  if (!config.oidcFile) return
  let provider
  try {
    provider = client(JSON.parse(await readFile(config.oidcFile, 'utf8')), config.origin, config.oidcRequest)
  } catch { console.warn('OIDC configuration unavailable') }
  const limit = throttle({ limit: 30, windowMs: 300000 })
  const fail = () => new Problem(401, 'Single sign-on unavailable. Return to the home page and use local sign-in.')
  const attributes = '; Path=/; HttpOnly; Secure; SameSite=Lax'
  server.get('/api/auth/oidc/start', async (req, reply) => {
    limit(req.ip)
    try {
      const { url, binding } = provider.start()
      reply.header('set-cookie', cookie + '=' + binding + '; Max-Age=300' + attributes)
      return reply.redirect(url)
    } catch { throw fail() }
  })
  server.get(callback, async (req, reply) => {
    limit(req.ip)
    reply.header('set-cookie', cookie + '=; Max-Age=0' + attributes)
    try {
      const binding = req.headers.cookie?.split(/; */).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1)
      const identity = await provider.complete(req.query, binding)
      for (const value of await issueSession(pool, config, identity)) reply.header('set-cookie', value)
      return reply.redirect('/')
    } catch { throw fail() }
  })
  return provider?.issuer
}
