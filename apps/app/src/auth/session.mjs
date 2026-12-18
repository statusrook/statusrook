import { createHmac, timingSafeEqual } from 'node:crypto'
import { fromNodeHeaders } from 'better-auth/node'
import { Problem } from '../api/problem.mjs'

const permissions = {
  viewer: new Set(['read']),
  operator: new Set(['read', 'operate']),
  admin: new Set(['read', 'operate', 'admin']),
}

export function requireOrigin(request, origin) {
  if (request.headers.origin !== origin) throw new Problem(403, 'Origin does not match this instance')
}

const csrf = (secret, authSession) => createHmac('sha256', secret)
  .update('statusrook-csrf-v1:').update(authSession).digest('base64url')

export async function authorize(pool, auth, config, request, permission, { write = false, recent = false, background = false } = {}) {
  if (write) requireOrigin(request, config.origin)
  const result = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
  if (!result) throw new Problem(401, 'Sign in required')
  const sessionId = result.session.id
  const { rows: [session] } = await pool.query(`
    SELECT p.user_id, p.role, s.created_at > clock_timestamp()-interval '5 minutes' AS recent
    FROM auth.session s JOIN app.principal p ON p.user_id=s.user_id
    WHERE s.id=$1 AND p.enabled AND s.expires_at > clock_timestamp()
      AND s.created_at > clock_timestamp()-interval '12 hours'
      AND s.last_activity_at > clock_timestamp()-interval '30 minutes'
  `, [sessionId])
  if (!session) throw new Problem(401, 'Sign in required')
  if (!permissions[session.role]?.has(permission)) throw new Problem(403, 'Permission denied')
  if (recent && !session.recent) throw new Problem(403, 'Sign in again to make this change')
  const csrfToken = csrf(config.secret, sessionId)
  if (write) {
    const provided = request.headers['x-csrf-token']
    if (typeof provided !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(provided) ||
        !timingSafeEqual(Buffer.from(provided), Buffer.from(csrfToken))) {
      throw new Problem(403, 'CSRF token invalid')
    }
  }
  const principal = { id: session.user_id, role: session.role, csrfToken, permissions: [...permissions[session.role]] }
  // Automatic dashboard refreshes must not extend the idle timeout.
  if (!write && (background || request.headers['x-statusrook-background'] === '1')) return principal
  const touched = await pool.query(`UPDATE auth.session SET last_activity_at=clock_timestamp()
    WHERE id=$1 AND expires_at>clock_timestamp() AND last_activity_at>clock_timestamp()-interval '30 minutes'`, [sessionId])
  if (!touched.rowCount) throw new Problem(401, 'Sign in required')
  return principal
}

// Bounded per-process budgets, keyed on the direct connection by default.
export function throttle({ limit, windowMs, capacity = 2048 }) {
  for (const value of [limit, windowMs, capacity]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid request budget')
  }
  const reservations = new Map()
  return (key) => {
    const now = Date.now()
    const reject = until => {
      const error = new Problem(429, 'Try again later')
      error.retryAfter = Math.max(1, Math.ceil((until - now) / 1000))
      throw error
    }
    const state = reservations.get(key)
    if (!state || now >= state.until) {
      if (reservations.size >= capacity) {
        for (const [entry, value] of reservations) if (now >= value.until) reservations.delete(entry)
        if (reservations.size >= capacity && !reservations.has(key)) reject(now + windowMs)
      }
      reservations.set(key, { until: now + windowMs, count: 1 })
    } else if (state.count >= limit) {
      reject(state.until)
    } else {
      state.count++
    }
  }
}
