import { check, id, json } from './common.mjs'

// Pointers are exact schema-approved paths. Never traverse inherited properties.
function field(item, path) {
  for (const key of path.slice(1).split('/')) {
    check(item && typeof item === 'object' && !Array.isArray(item) && Object.hasOwn(item, key))
    item = item[key]
  }
  return item
}

function snapshot(items, mapping, better = false) {
  check(Array.isArray(items) && items.length > 0 && items.length <= 2000)
  const seen = new Set(), component = [], observations = [], warnings = []
  for (const item of items) {
    const key = id(field(item, mapping.id))
    check(!seen.has(key))
    seen.add(key)
    const label = field(item, mapping.label)
    check(typeof label === 'string' && label.trim() && label.length <= 200 && !/[<>\p{Cc}]/u.test(label))
    component.push({ key, label })
    const value = field(item, mapping.status)
    check(typeof value === 'string' && value.length > 0 && value.length <= 100)
    const stale = better && item.attributes.status_not_updated_since != null
    const known = Object.hasOwn(mapping.states, value)
    if (stale || !known) warnings.push({ code: stale ? 'stale-resource' : 'unknown-state', id: key })
    const state = stale || !known ? 'unknown' : mapping.states[value]
    observations.push({ key, impact: state === 'maintenance' ? 'unknown' : state, maintenance: state === 'maintenance' })
  }
  return { coverage: 'snapshot', count: items.length, dimensions: { component }, observations, warnings }
}

export function mappedComponents(body, headers, source) {
  const data = json(body, headers)
  return snapshot(field(data, source.mapping.collection), source.mapping)
}

const resources = {
  id: '/id', label: '/attributes/public_name', status: '/attributes/status',
  states: { operational: 'operational', degraded: 'degraded', downtime: 'major', maintenance: 'maintenance' },
}

export function betterStack(body, headers) {
  // Some public Better Stack feeds label their JSON response as text/html.
  // JSON parsing and full resource validation still apply.
  const declared = /^text\/html(?:;|$)/i.test(headers['content-type']) && body.toString('utf8').trimStart().startsWith('{')
    ? { ...headers, 'content-type': 'application/json' } : headers
  const { data, included } = json(body, declared)
  check(data.type === 'status_page' && Array.isArray(included) && included.length <= 2000)
  id(data.id)
  const refs = data.relationships.resources.data
  check(Array.isArray(refs) && refs.length <= 2000)
  const items = included.filter(item => item.type === 'status_page_resource')
  const keys = new Set(refs.map(ref => {
    check(ref.type === 'status_page_resource')
    return id(ref.id)
  }))
  check(keys.size === refs.length && keys.size === items.length && items.every(item => keys.has(item.id)))
  return snapshot(items, resources, true)
}
