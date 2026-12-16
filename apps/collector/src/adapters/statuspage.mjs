// Validate the public summary envelope and authoritative component inventory.
// Incident reduction is separate and must never consume the raw source text.
export function summary(body, headers) {
  if (!/^application\/json(?:;|$)/i.test(headers['content-type'])) throw new Error()
  const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(body))
  const lists = [data.components, data.incidents, data.scheduled_maintenances]
  if (
    !data.page?.id ||
    !['none', 'minor', 'major', 'critical', 'maintenance'].includes(data.status?.indicator) ||
    !lists.every(Array.isArray)
  )
    throw new Error()
  const count = lists.reduce((n, list) => n + list.length, 0)
  if (count > 2000) throw new Error()
  for (const list of lists) {
    const ids = new Set()
    for (const { id, name, status } of list) {
      if (
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        ids.has(id) ||
        typeof name !== 'string' ||
        !name.trim() ||
        name.length > 200 ||
        /[<>\p{Cc}]/u.test(name) ||
        typeof status !== 'string' ||
        !status
      )
        throw new Error()
      ids.add(id)
    }
  }
  const component = data.components.map(({ id, name, status }) => {
    if (
      !['operational', 'under_maintenance', 'degraded_performance', 'partial_outage', 'major_outage'].includes(
        status,
      )
    ) {
      throw new Error()
    }
    return { key: id, label: name }
  })
  return { coverage: 'snapshot', count, dimensions: { component } }
}
