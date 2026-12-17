import { digest, json, record } from '../adapters/common.mjs'
import { pageSize, trackerPage } from '../adapters/tracker.ts'
import { evaluate } from './result.mjs'

// One request per ordinary lease. Only a terminal page can publish evidence.
export async function pollTracker(job, pending, signal, request) {
  const prior = pending.get(job.id)
  pending.delete(job.id)
  signal.throwIfAborted()
  const resume = prior && prior.generation + 1n === BigInt(job.generation) &&
    prior.mapping === job.mapping_hash && prior.expires > +job.started
  const { page, previous, incidents } = resume ? prior : { page: 1, previous: 0, incidents: [] }
  const endpoint = job.source.endpoint +
    '?labels=incident&state=all&sort=created&direction=asc&per_page=' + pageSize + '&page=' + page
  const response = await request({ ...job.source, endpoint }, {}, signal)
  signal.throwIfAborted()
  if (response.status === 304) return { error: 'invalid-304' }
  const result = evaluate(job, response, new Date(), (body, headers) => {
    const parsed = trackerPage(json(body, headers), page, previous)
    const combined = incidents.concat(parsed.issues.map(issue => record({
      key: String(issue.number), reported: issue.reported, start: issue.start, end: issue.end, phase: issue.phase,
    })))
    return { coverage: 'events', count: combined.length, incidents: combined, more: parsed.more, previous: parsed.previous }
  })
  result.bytes = response.body?.length
  if (result.error) return result
  const data = result.result
  if (data.more) {
    return { bytes: result.bytes, pending: { page: page + 1, previous: data.previous, incidents: data.incidents,
      generation: BigInt(job.generation), mapping: job.mapping_hash, expires: resume ? prior.expires : +job.started + job.horizon * 1000 } }
  }
  return { result: data, bytes: result.bytes, digest: Buffer.from(digest(data.incidents), 'hex') }
}
