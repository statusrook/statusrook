import { createHash } from 'node:crypto'

const date = (value) => {
  if (!value || !/^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(value)) return null
  const parsed = new Date(value)
  return parsed.toUTCString() === value ? parsed : null
}

export function conditional(job) {
  if (!job.baseline_hash || job.baseline_hash !== job.mapping_hash || !job.last_valid || !job.snapshot_hash)
    return {}
  return { etag: job.etag, modified: job.modified }
}

export function evaluate(job, response, now, parser) {
  const { status, headers, body } = response
  const retry = headers['retry-after']
  const retryAt = /^\d+$/.test(retry)
    ? new Date(Math.min(8640000000000000, +now + Number(retry) * 1000))
    : date(retry)
  if (status !== 200 && status !== 304) return { error: 'http-' + status, retryAt }
  if (job.source?.adapter === 'better-stack' && headers.age !== undefined &&
      (!/^\d+$/.test(headers.age) || Number(headers.age) >= job.horizon))
    return { error: 'invalid-payload' }
  const cache = job.source?.adapter === 'better-stack' && headers.age !== undefined
    ? { cacheAge: Number(headers.age) } : {}
  const etag = /^(?:W\/)?"[\x21\x23-\x7e]{0,512}"$/.test(headers.etag) ? headers.etag : null
  const modified = date(headers['last-modified'])
  if (status === 304) {
    const sent = conditional(job)
    if (
      (!sent.etag && !sent.modified) ||
      ('etag' in headers && (!etag || sent.etag !== etag)) ||
      ('last-modified' in headers && (!modified || +sent.modified !== +modified))
    )
      return { error: 'invalid-304' }
    return { unchanged: true, ...cache, ...sent, digest: job.snapshot_hash }
  }
  try {
    if (!body?.length || modified > now) throw new Error()
    const result = parser(body, headers, job.source, now)
    if (
      result.coverage !== job.source.coverage ||
      result.incidents?.some((item) => Date.parse(item.reportedAt) > +now) ||
      !Number.isInteger(result.count) ||
      result.count < 0 ||
      result.count > 2000 ||
      (result.timestamp != null &&
        (!Number.isFinite(result.timestamp) ||
          result.timestamp > +now ||
          +now - result.timestamp >= job.horizon * 1000))
    )
      throw new Error()
    return { ...cache, digest: createHash('sha256').update(body).digest(), etag: result.deferredUntil ? null : etag,
      modified: result.deferredUntil ? null : modified, result }
  } catch {
    return { error: 'invalid-payload', retryAt }
  }
}

export function schedule(job, result, now, random) {
  const errors = result.error ? job.errors + 1 : 0
  const denied = ['http-401', 'http-403', 'http-404'].includes(result.error) ? job.denied + 1 : 0
  const delay =
    result.error === 'invalid-304'
      ? job.base
      : Math.max(job.base, Math.min(21600, job.base * 2 ** Math.min(errors, 10)))
  const due = new Date(Math.max(+now + delay * 1000 * (1 + random() / 10), +result.retryAt || 0))
  return { errors, denied, due }
}
