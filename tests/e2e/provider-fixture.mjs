import { readFile, readdir } from 'node:fs/promises'

export const origin = 'https://fixture.example.org'
export const catalog = []
for (const category of await readdir('providers', { withFileTypes: true })) {
  if (!category.isDirectory()) continue
  for (const name of await readdir('providers/' + category.name)) {
    if (!name.endsWith('.json')) continue
    const item = JSON.parse(await readFile('providers/' + category.name + '/' + name))
    catalog.push({ ...item, retired: false, limitations: [], dimensions: [], pairs: [],
      capabilities: [...new Set(item.sources.flatMap(source => source.capabilities))],
      intervalSeconds: Math.min(...item.sources.map(source => source.intervalSeconds)) })
  }
}
catalog.sort((a,b) => a.name.localeCompare(b.name))

export async function fixture(page, { viewer = false, retired = false } = {}) {
  const state = { monitors: [], writes: [], pageTwo: false, ready: false, reject: false, failCatalog: false }
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/' || url.pathname.startsWith('/assets/')) {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.split('/').at(-1)
      return route.fulfill({ body: await readFile('apps/app/src/web/' + file),
        contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' })
    }
    const path = url.pathname
    if (path === '/api/v1/setup') return route.fulfill({ json: { claimed: true } })
    if (path === '/api/v1/session')
      return route.fulfill({ json: { permissions: viewer ? ['read'] : ['read','operate'], csrfToken: 'fixture' } })
    if (path.startsWith('/api/v1/providers/')) {
      const provider = catalog.find(p => p.id === path.split('/').at(-1))
      return route.fulfill({ json: { ...provider, retired: retired && provider.id === 'cloudflare',
        dimensions: state.discovered ?? provider.dimensions } })
    }
    if (path === '/api/v1/providers') {
      if (state.failCatalog) return route.fulfill({ status: 503, json: { title: 'Catalog unavailable' } })
      const rows = catalog.filter(p => (!url.searchParams.get('q') ||
        (p.name + ' ' + p.id).toLowerCase().includes(url.searchParams.get('q').toLowerCase())) &&
        (!url.searchParams.get('category') || p.category === url.searchParams.get('category')) &&
        (!url.searchParams.get('monitored') || String(state.monitors.some(m => m.enabled && m.providerId === p.id)) === url.searchParams.get('monitored')))
        .map(p => ({ ...p, retired: retired && p.id === 'cloudflare' }))
      const offset = url.searchParams.get('cursor') ? 100 : 0
      if (offset) state.pageTwo = true
      return route.fulfill({ json: { items: rows.slice(offset, offset + 100), nextCursor: rows.length > offset + 100 ? 'second-page' : null } })
    }
    if (path === '/api/v1/overview') return route.fulfill({ json: { asOfSeq: '0', items: state.monitors.filter(m => m.enabled).map(m => ({
      monitorId: m.id, providerId: m.providerId, impact: state.impact ?? (state.ready ? 'operational' : 'unknown'),
      freshness: state.freshness ?? (state.ready ? 'fresh' : 'pending'), coverage: state.coverage ?? (state.ready ? 'complete' : 'unknown'),
      lastValidAt: state.ready ? new Date().toISOString() : null,
      validUntil: state.ready ? new Date(Date.now() + 600000).toISOString() : null,
      nextAt: new Date(Date.now() + 300000).toISOString(),
    })) } })
    if (path === '/api/v1/monitors' && request.method() === 'GET')
      return route.fulfill({ json: { items: state.monitors, nextCursor: null } })
    if (path.startsWith('/api/v1/monitors') && request.method() !== 'GET') {
      state.writes.push({ method: request.method(), body: request.postDataJSON(), headers: request.headers() })
      if (state.reject) return route.fulfill({ status: 412, json: { title: 'Monitor changed. Reload before saving.' } })
      const body = request.postDataJSON()
      if (request.method() === 'POST') state.monitors.push({ ...body, id: '00000000-0000-4000-8000-000000000001', version: 1 })
      else state.monitors = state.monitors.map(m => path.endsWith(m.id) ? { ...body, id: m.id, version: m.version + 1 } : m)
      return route.fulfill({ status: request.method() === 'POST' ? 201 : 200, json: state.monitors.find(m => m.providerId === body.providerId) })
    }
    return route.abort()
  })
  return state
}
