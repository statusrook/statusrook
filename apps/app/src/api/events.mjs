import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { invalid, Problem } from './problem.mjs'

// Read the committed watermark and the corresponding rows in one statement.
// A missing sequence, including an interior retention gap, requires a new snapshot.
export async function changes(pool, after, operate) {
  const { rows } = await pool.query(
    `SELECT c.last_event,e.seq,e.type,s.provider_id,
    EXISTS(SELECT FROM watch.monitor m WHERE m.enabled AND m.provider_id=s.provider_id) AS watched
    FROM facts.counter c LEFT JOIN facts.event e ON e.seq>$1 AND c.last_event-$1<=1000 AND $1>=c.replay_floor
    LEFT JOIN catalog.source s ON s.id=e.source_id ORDER BY e.seq`,
    [after],
  )
  const end = BigInt(rows[0].last_event)
  const events = rows.filter((row) => row.seq !== null)
  if (end - BigInt(after) !== BigInt(events.length)) return null
  return events.map((row) => {
    const allowed = row.type.startsWith('health-') ? operate : row.watched
    // Advance the cursor across hidden events without revealing their subject.
    const data = allowed ? { type: row.type, providerId: row.provider_id } : null
    return { seq: row.seq, data }
  })
}

export function eventRoute(server, pool, origin, authenticate, reserve) {
  const streams = new Map()
  const shutdown = new AbortController()
  server.addHook('preClose', async () => shutdown.abort())
  server.get('/api/v1/events', async (req, reply) => {
    if (req.headers.authorization !== undefined) throw new Problem(403, 'Session required')
    if (req.headers.origin && req.headers.origin !== origin) throw new Problem(403, 'Invalid origin')
    let after = req.headers['last-event-id'] ?? req.query.after ?? '0'
    if (
      Object.keys(req.query).some((key) => key !== 'after') ||
      typeof after !== 'string' ||
      !/^\d{1,19}$/.test(after) ||
      BigInt(after) > 9223372036854775807n
    )
      throw invalid()
    const actor = await authenticate(req)
    reserve(actor)
    const count = streams.get(actor.id) ?? 0
    if (count >= 3) {
      reply.header('Retry-After', '15')
      throw new Problem(429, 'Too many event streams')
    }
    streams.set(actor.id, count + 1)
    const client = new AbortController()
    const signal = AbortSignal.any([client.signal, shutdown.signal])
    reply.raw.once('close', () => client.abort())
    async function* watch() {
      try {
        yield ': connected\n\n'
        let heartbeat
        while (!signal.aborted) {
          const current = await authenticate(req)
          if (current.id !== actor.id) return
          const batch = await changes(pool, after, current.permissions.includes('operate'))
          if (!batch) {
            yield 'event: reset\ndata: {}\n\n'
            return
          }
          for (const { seq, data } of batch) {
            if (signal.aborted) return
            after = seq
            yield (
              'id: ' +
              seq +
              '\nevent: ' +
              (data ? 'change' : 'cursor') +
              '\ndata: ' +
              JSON.stringify(data) +
              '\n\n'
            )
          }
          if (current.permissions.includes('operate')) {
            const { rows } = await pool.query(
              "SELECT seen_at::text FROM ingest.heartbeat WHERE worker='collector'",
            )
            const seen = rows[0]?.seen_at
            if (heartbeat !== seen) yield 'event: health\ndata: {}\n\n'
            heartbeat = seen
          }
          yield ': keepalive\n\n'
          await delay(3000, undefined, { signal })
        }
      } catch (error) {
        if (!signal.aborted && error.status === 401) yield 'event: revoked\ndata: {}\n\n'
      } finally {
        const remaining = streams.get(actor.id) - 1
        if (remaining) streams.set(actor.id, remaining)
        else streams.delete(actor.id)
      }
    }
    return reply
      .type('text/event-stream')
      .header('X-Accel-Buffering', 'no')
      .send(Readable.from(watch(), { objectMode: false }))
  })
}
