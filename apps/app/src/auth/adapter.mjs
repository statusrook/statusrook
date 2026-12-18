import { randomUUID } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { fromNodeHeaders } from 'better-auth/node'
import { drizzle } from 'drizzle-orm/node-postgres'
import { hashPassword, verifyPassword } from './passwords.mjs'
import { sendProblem } from '../api/problem.mjs'
import * as schema from './schema.mjs'

export function createAuth(connection, { origin, secret, development }, plugins = []) {
  return betterAuth({
    baseURL: origin,
    plugins,
    secret,
    database: drizzleAdapter(drizzle(connection), { provider: 'pg', schema, transaction: false }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 15,
      maxPasswordLength: 256, // Better Auth counts UTF-16 units. The project validates Unicode code points.
      password: { hash: hashPassword, verify: verifyPassword },
    },
    session: { expiresIn: 12 * 60 * 60, disableSessionRefresh: true, cookieCache: { enabled: false } },
    rateLimit: { enabled: false, storage: 'memory' },
    logger: { disabled: true },
    databaseHooks: {
      session: { create: { async before(session) {
        const { rowCount } = await connection.query('SELECT 1 FROM app.principal WHERE user_id=$1 AND enabled', [session.userId])
        return rowCount > 0
      } } },
    },
    advanced: {
      database: { generateId: () => randomUUID() },
      useSecureCookies: false,
      defaultCookieAttributes: { secure: !development },
      cookies: { session_token: { name: development ? 'statusrook-dev' : '__Host-statusrook' } },
      ipAddress: { ipAddressHeaders: [] },
    },
  })
}

export async function forwardAuth(auth, origin, request, reply) {
  const headers = fromNodeHeaders(request.headers)
  // Node/Fastify identified the immediate peer. Better Auth must not consume client forwarding headers.
  headers.delete('x-forwarded-for')
  headers.delete('x-real-ip')
  headers.delete('forwarded')
  const response = await auth.handler(new Request(origin + request.url, {
    method: request.method,
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
  }))
  if (!response.ok) {
    return sendProblem(reply, response.status === 429 ? 429 : 401,
      response.status === 429 ? 'Try again later' : 'Sign in required')
  }
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') reply.header(name, value)
  }
  const cookies = response.headers.getSetCookie()
  if (cookies.length) reply.header('set-cookie', cookies)
  // The browser uses only the HttpOnly cookie. Do not return Better Auth's raw bearer token.
  return reply.send({ ok: true })
}
