// Fixed public GitHub REST issue convention for reviewed incident repositories.
export const pageSize = 30
export const pageLimit = 3

type Issue = { number: number, reported: string, phase: 'open' | 'resolved', start: string, end: string | null }

function requireField(ok: unknown): asserts ok {
  if (!ok) throw new Error('invalid-tracker')
}

export function trackerPage(data: unknown, page: number, previous: number) {
  requireField(Number.isInteger(page) && page >= 1 && page <= pageLimit)
  requireField(Array.isArray(data) && data.length <= pageSize)
  const more = data.length === pageSize
  requireField(!more || page < pageLimit)
  const issues: Issue[] = []
  for (const row of data) {
    requireField(row && Number.isSafeInteger(row.number) && row.number > previous)
    previous = row.number
    if (Object.hasOwn(row, 'pull_request')) continue
    requireField(Array.isArray(row.labels) && row.labels.every((l: { name: unknown }) => typeof l?.name === 'string'))
    const labels = row.labels.map((l: { name: string }) => l.name)
    requireField(labels.includes('incident'))
    requireField(typeof row.created_at === 'string' && typeof row.updated_at === 'string')
    requireField(row.state === 'open' ? row.closed_at === null :
      row.state === 'closed' && typeof row.closed_at === 'string' && labels.includes('resolved'))
    issues.push({ number: row.number, reported: row.updated_at, start: row.created_at,
      end: row.closed_at, phase: row.state === 'open' ? 'open' : 'resolved' })
  }
  return { issues, previous, more }
}
