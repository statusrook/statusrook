import { createHash } from 'node:crypto'
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function check(ok) {
  if (!ok) throw new Error('invalid-feed')
}

export function json(body, headers) {
  check(/^application\/json(?:;|$)/i.test(headers['content-type']))
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(body))
}

export function id(value) {
  check(typeof value === 'string' && /^[\w.-]{1,128}$/.test(value))
  return value
}

export function instant(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))
  check(new Date(value.slice(0, 10)).toISOString().startsWith(value.slice(0, 10)))
  return new Date(value).toISOString()
}

export function lookup(map, key) {
  check(typeof key === 'string' && Object.hasOwn(map, key))
  return map[key]
}

export function scopes(items, kind) {
  check(Array.isArray(items) && items.length <= 2000)
  const keys = items.map((item) => id(item.id))
  check(new Set(keys).size === keys.length)
  return keys.sort().map((key) => ({ kind, key }))
}

export function record({
  key,
  kind = 'incident',
  phase,
  impact = 'unknown',
  reported,
  start,
  end,
  scope = [],
  schedule = null,
  change = null,
}) {
  const reportedAt = instant(reported)
  const from = start == null ? null : instant(start)
  const to = end == null ? null : instant(end)
  check(!to || (from && from <= to && to <= reportedAt))
  if (schedule && schedule.end != null) check(schedule.start < schedule.end)
  check(!from || from <= reportedAt)
  return { key: id(key), kind, phase, impact, reportedAt, from, to, scope, schedule, change }
}
