const now = new Date('2026-06-01T12:00:00Z')
const start = '2026-06-01T11:00:00Z'

export function fixture(source, key, resolved) {
  const part = { id: key + '-api', name: 'Sample API', status: resolved ? 'operational' : 'major_outage' }
  const id = key + '-event'
  if (source.adapter === 'atom')
    return (
      '<feed xmlns="http://www.w3.org/2005/Atom">' +
      (resolved
        ? ''
        : '<entry><id>' + id + '</id><updated>' + start + '</updated><title>Sample</title></entry>') +
      '</feed>'
    )
  if (['azure', 'rss', 'redis-rss'].includes(source.adapter)) {
    const item =
      '<item><guid>' +
      id +
      '</guid><title>Sample</title><pubDate>Mon, 01 Jun 2026 11:00:00 GMT</pubDate></item>'
    return '<rss><channel>' + (resolved ? '' : item) + '</channel></rss>'
  }
  if (source.adapter === 'better-stack') {
    const resource = { type: 'status_page_resource', id: part.id }
    return JSON.stringify({
      data: { type: 'status_page', id: key, relationships: { resources: { data: [resource] } } },
      included: [
        {
          ...resource,
          attributes: { public_name: 'Sample API', status: resolved ? 'operational' : 'downtime' },
        },
      ],
    })
  }
  const row = {
    statuspage: {
      page: { id: key },
      status: { indicator: resolved ? 'none' : 'critical' },
      components: [part],
      incidents: [
        {
          id,
          status: resolved ? 'resolved' : 'investigating',
          impact: 'critical',
          components: [part],
          created_at: start,
          updated_at: resolved ? now : start,
          resolved_at: resolved ? now : null,
        },
      ],
      scheduled_maintenances: [],
    },
    gcp: [
      {
        id,
        begin: start,
        modified: resolved ? now : start,
        updates: [],
        affected_products: [part],
        currently_affected_locations: [{ id: key + '-west' }],
        end: resolved ? now : null,
      },
    ],
    instatus: {
      page: { status: resolved ? 'UP' : 'HASISSUES' },
      activeMaintenances: [],
      activeIncidents: [
        {
          id,
          started: start,
          updatedAt: resolved ? now : start,
          status: resolved ? 'RESOLVED' : 'INVESTIGATING',
        },
      ],
    },
  }[source.adapter]
  return JSON.stringify(row)
}
