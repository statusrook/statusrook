import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const provider = {
  id: 'demo',
  name: 'Demo Cloud',
  category: 'cloud',
  homepage: 'https://example.org',
  capabilities: ['regions', 'components'],
  intervalSeconds: 300,
  retired: false,
  limitations: [],
  pairs: [['api', 'west']],
  dimensions: [
    { kind: 'component', name: 'API', id: 'api' },
    { kind: 'region', name: 'West', id: 'west' },
    { kind: 'region', name: 'East', id: 'east' },
  ],
}
const origin = 'https://fixture.example.org'
async function checkKeyboardContrast(page) {
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  const ratios = await skip.evaluate((link) => {
    function luminance(rgb) {
      const channels = rgb.match(/\d+/g).slice(0, 3).map((value) => {
        const n = Number(value) / 255
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
    }
    function contrast(a, b) {
      const values = [luminance(a), luminance(b)]
      return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)
    }
    const style = getComputedStyle(link)
    const body = getComputedStyle(document.body)
    return [
      contrast(body.color, body.backgroundColor),
      contrast(style.color, style.backgroundColor),
      style.outlineStyle === 'none' ? 0 : contrast(style.outlineColor, body.backgroundColor),
    ]
  })
  expect(ratios[0]).toBeGreaterThanOrEqual(4.5)
  expect(ratios[1]).toBeGreaterThanOrEqual(4.5)
  expect(ratios[2]).toBeGreaterThanOrEqual(3)
  await page.keyboard.press('Enter')
  await expect(page.locator('.workspace')).toBeFocused()
}

for (const width of [320, 360, 1200])
  test('catalog keyboard flow at ' + width + 'px', async ({ page }) => {
    await page.emulateMedia({ colorScheme: width === 360 ? 'dark' : 'light' })
    await page.setViewportSize({ width, height: 780 })
    const assets = new Map([
      ['/', 'index.html'],
      ['/assets/statusrook.css', 'statusrook.css'],
      ['/assets/statusrook.js', 'statusrook.js'],
      ['/assets/catalog.js', 'catalog.js'],
    ])
    const writes = []
    await page.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      if (assets.has(url.pathname)) {
        const file = assets.get(url.pathname)
        const body = await readFile('apps/app/src/web/' + file)
        return route.fulfill({
          body,
          contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html',
        })
      }
      const path = url.pathname.split('/').at(-1)
      if (path === 'setup') return route.fulfill({ json: { claimed: true } })
      if (path === 'session')
        return route.fulfill({
          json: { role: 'operator', permissions: ['read', 'operate'], csrfToken: 'fixture' },
        })
      if (url.pathname.startsWith('/api/v1/providers/'))
        return route.fulfill({ json: path === 'held' ? { ...provider, id: 'held', name: 'Retired', retired: true } : provider })
      if (path === 'providers')
        return route.fulfill({
          json: {
            items:
              url.searchParams.get('q') === 'absent'
                ? []
                : [provider, { ...provider, id: 'held', name: 'Retired', retired: true }],
            nextCursor: null,
          },
        })
      if (path === 'monitors') {
        if (req.method() === 'POST') {
          writes.push(req.postDataJSON())
          return route.fulfill({ status: 201, json: { id: 'new' } })
        }
        const existing = {
          id: 'existing',
          providerId: 'held',
          name: 'Old monitor',
          version: 1,
          enabled: true,
          components: [],
          regions: [],
          includeUnspecified: false,
        }
        return route.fulfill({ json: { items: [existing], nextCursor: null } })
      }
      return route.abort()
    })
    await page.goto(origin + '/?view=providers')
    const search = page.getByRole('searchbox', { name: 'Name, alias or ID' })
    await expect(search).toBeVisible()
    await checkKeyboardContrast(page)
    await search.fill('absent')
    await search.press('Enter')
    await expect(page.getByText(/No matches/)).toBeVisible()
    await page.getByRole('link', { name: 'Clear filters' }).press('Enter')
    // The form renders before the provider summary and results arrive.
    const add = page.getByRole('button', { name: 'Add monitor' })
    await expect(add.first()).toBeVisible()
    await search.fill('Nimbus')
    await page.getByRole('combobox', { name: 'Category' }).fill('cloud')
    await page.getByText('More filters', { exact: true }).press('Enter')
    await page.getByRole('searchbox', { name: 'Region' }).fill('West')
    await page.getByRole('button', { name: 'Search' }).press('Enter')
    await expect(page).toHaveURL(/q=Nimbus&category=cloud&region=West/)
    await expect(add.last()).toBeDisabled()
    await page.getByRole('button', { name: 'Edit Old monitor' }).press('Enter')
    await expect(page.getByLabel('Enable monitoring')).not.toBeChecked()
    await expect(page.getByLabel('Enable monitoring')).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    await page.keyboard.press('Escape')
    // Closing removes the dialog and refocuses its opener in a later task.
    await expect(page.locator('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Edit Old monitor' })).toBeFocused()
    await add.first().press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Monitor name')).toBeFocused()
    await expect(dialog.getByText(/All components · All regions/)).toBeVisible()
    await dialog.getByLabel('API').press('Space')
    await dialog.getByLabel('East').press('Space')
    await expect(dialog.getByRole('button', { name: 'Create monitor' })).toBeDisabled()
    await dialog.getByLabel('East').press('Space')
    await dialog.getByLabel('West').press('Space')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
    await dialog.getByRole('button', { name: 'Create monitor' }).press('Enter')
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]).toMatchObject({
      components: ['api'],
      regions: ['west'],
      includeUnspecified: false,
      enabled: true,
    })
  })

test('resume setup and distinguish stale, disconnected and current snapshots with REST fallback', async ({
  page,
}) => {
  await page.clock.install()
  await page.addInitScript(() => {
    window.EventSource = undefined
  })
  let step = 'smtp',
    down = false,
    items = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === '/' || path.startsWith('/assets/')) {
      const file = path === '/' ? 'index.html' : path.split('/').at(-1)
      return route.fulfill({
        body: await readFile('apps/app/src/web/' + file),
        contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html',
      })
    }
    if (path === '/api/v1/setup') return route.fulfill({ json: { claimed: true } })
    if (path === '/api/v1/session')
      return route.fulfill({
        json: {
          permissions: ['read', 'operate', 'admin'],
          csrfToken: 'test',
          setup: { step, origin, zone: 'Europe/Paris' },
        },
      })
    if (path === '/api/v1/setup/skip-smtp') {
      expect(request.headers()['x-csrf-token']).toBe('test')
      step = 'provider'
      return route.fulfill({ status: 204 })
    }
    if (path === '/api/v1/providers/demo') return route.fulfill({ json: provider })
    if (path === '/api/v1/providers') return route.fulfill({ json: { items: [provider], nextCursor: null } })
    if (path === '/api/v1/monitors') {
      if (request.method() === 'POST') step = 'complete'
      return route.fulfill({ json: { items: [], nextCursor: null } })
    }
    if (path === '/api/v1/overview') return down ? route.abort() : route.fulfill({ json: { items, asOfSeq: '8' } })
    return route.abort()
  })
  await page.goto(origin)
  await expect(page.getByText(/Europe\/Paris/)).toBeVisible()
  await page.getByText('Skip SMTP and choose a provider').click()
  await expect(page.getByText('Choose your first provider')).toBeVisible()
  await page.goto(origin)
  await page.getByText('Add monitor').click()
  await page.getByText('Create monitor').click()
  await expect(page.getByText('No active monitors')).toBeVisible()
  const row = { providerId: 'demo', impact: 'operational', freshness: 'fresh', coverage: 'complete', scope: 'all' }
  items = [
    row,
    { ...row, impact: 'major', activeMaintenance: true },
    { ...row, impact: 'unknown', freshness: 'stale', lastReportedImpact: 'major' },
  ]
  await page.clock.fastForward(16000)
  await expect(page.getByText('Healthy')).toBeVisible()
  await expect(page.getByText('Active impact')).toBeVisible()
  await expect(page.getByText(/Maintenance active/)).toBeVisible()
  await expect(page.getByText('Last reported major')).toBeVisible()
  await expect(page.getByText(/Refreshing by REST/)).toBeVisible()
  down = true
  await page.clock.fastForward(16000)
  await expect(page.getByText(/Disconnected/)).toBeVisible()
  await expect(page.getByText('Healthy')).toHaveCount(0)
  await expect(page.getByText(/Current impact unknown/)).toHaveCount(3)
  down = false
  await page.clock.fastForward(16000)
  await expect(page.getByText('Healthy')).toBeVisible()
})

test('maintenance shows dual times, unknown ends and overlap without inferring recovery', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const start = '2026-01-02T10:00:00.000Z'
  const work = {
    providerId: 'demo',
    sourceKey: 'feed',
    title: 'Network work',
    id: 'work',
    kind: 'maintenance',
    firstSeen: start,
    phase: 'scheduled',
    freshness: 'fresh',
    impact: 'unknown',
    scheduledStart: start,
    scheduledEnd: null,
    sourceUrl: 'https://example.org',
    scopes: [{ component: 'API' }],
  }
  const items = [
    work,
    { ...work, id: 'cancel', title: 'Cancelled work', phase: 'cancelled' },
    {
      ...work,
      id: 'outage',
      title: 'Disruption',
      kind: 'incident',
      sourceStart: start,
      impact: 'major',
      phase: 'investigating',
    },
  ]
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path === '/' || path.startsWith('/assets/')) {
      const file = path === '/' ? 'index.html' : path.split('/').at(-1)
      return route.fulfill({
        body: await readFile('apps/app/src/web/' + file),
        contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html',
      })
    }
    if (path === '/api/v1/setup') return route.fulfill({ json: { claimed: true } })
    if (path === '/api/v1/session') return route.fulfill({ json: { permissions: ['read'] } })
    if (path === '/api/v1/incidents') return route.fulfill({ json: { items, nextCursor: null } })
    if (path.endsWith('/revisions'))
      return route.fulfill({
        json: {
          items: [
            {
              phase: 'scheduled',
              impact: 'unknown',
              observedAt: start,
              reportedAt: start,
              text: '<b>plain</b>',
              late: true,
            },
          ],
          nextCursor: null,
        },
      })
    return route.abort()
  })
  await page.goto(origin + '/?view=maintenance')
  const card = page.getByRole('article').filter({ hasText: 'Network work' })
  await expect(card.getByText(/Scheduled start .* · 2026-01-02 10:00:00 UTC/)).toBeVisible()
  await expect(card.getByText('Scheduled end Unknown')).toBeVisible()
  await expect(page.getByText(/Overlaps Disruption/)).toHaveCount(1)
  await expect(page.getByText('cancelled · unknown · fresh')).toBeVisible()
  await card.getByText('Revision history').press('Enter')
  await card.getByText('Load updates').press('Enter')
  await expect(card.getByText(/Late correction/)).toBeVisible()
  await expect(card.getByText('<b>plain</b>')).toBeVisible()
  await page.getByRole('link', { name: 'Incidents' }).click()
  await expect(page.getByText('investigating · major · fresh')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('notification editor, preview, synthetic send and filtered replay work by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 820 })
  let admin = true
  const writes = []
  const channel = { id: 'c1', version: 1, kind: 'webhook', enabled: true, label: 'Operations' }
  const delivery = {
    id: 'd1',
    state: 'dead',
    eventSeq: '42',
    attemptCount: 1,
    channelId: 'c1',
    createdAt: new Date().toISOString(),
  }
  let filter
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path === '/' || path.startsWith('/assets/')) {
      const file = path === '/' ? 'index.html' : path.split('/').at(-1)
      return route.fulfill({
        body: await readFile('apps/app/src/web/' + file),
        contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html',
      })
    }
    if (path === '/api/v1/setup') return route.fulfill({ json: { claimed: true } })
    if (path === '/api/v1/session')
      return route.fulfill({
        json: { permissions: admin ? ['read', 'operate', 'admin'] : ['read', 'operate'], csrfToken: 'fixture' },
      })
    if (req.method() !== 'GET') {
      writes.push({ path, body: req.postDataJSON(), headers: req.headers() })
      return route.fulfill({ json: { matchingEvents: 2, destinations: 1 } })
    }
    if (path.endsWith('/deliveries')) filter = url.searchParams.get('state')
    const items = {
      channels: [channel],
      monitors: [{ id: 'm1', name: 'Cloud', providerId: 'demo' }],
      rules: [],
      deliveries: [delivery],
    }
    return route.fulfill({ json: { items: items[path.split('/').at(-1)] ?? [], nextCursor: null } })
  })
  await page.goto(origin + '/?view=notifications')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Edit destination').press('Enter')
  await expect(page.getByLabel('Public HTTPS URL')).toHaveCount(0)
  await page.getByLabel('Replace connection settings').press('Space')
  await expect(page.getByLabel('Public HTTPS URL')).toHaveValue('')
  await page.keyboard.press('Escape')
  await button('Add rule').press('Enter')
  await page.getByLabel('Rule name').fill('Page operator')
  for (const name of ['Cloud · demo', 'Operations', 'incident', 'opened'])
    await page.getByRole('checkbox', { name, exact: true }).press('Space')
  await button('Preview matches').press('Enter')
  await expect(page.getByText(/2 of the latest 100/)).toBeVisible()
  expect(writes[0].body.monitorIds).toEqual(['m1'])
  await page.keyboard.press('Escape')
  page.on('dialog', (dialog) => dialog.accept())
  await button('Send test').press('Enter')
  await expect.poll(() => writes[1]?.path).toBe('/api/v1/channels/c1/test')
  await page.getByLabel('Outcome').selectOption('dead')
  await button('Refresh history').press('Enter')
  await expect.poll(() => filter).toBe('dead')
  await button('Replay').press('Enter')
  await expect.poll(() => writes[2]?.path).toBe('/api/v1/deliveries/d1/replay')
  expect(writes[2].headers['idempotency-key']).toBeTruthy()
  admin = false
  await page.reload()
  await expect(button('Send test')).toBeVisible()
  await expect(button('Edit destination')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('reports filter by scope, reject oversized ranges and download the displayed snapshot on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const requests = []
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/' || url.pathname.startsWith('/assets/')) {
      const file = url.pathname.split('/').at(-1) || 'index.html'
      const body = await readFile('apps/app/src/web/' + file)
      return route.fulfill({body, contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html'})
    }
    switch (url.pathname.split('/').at(-1)) {
      case 'setup': return route.fulfill({json:{claimed:true}})
      case 'session': return route.fulfill({json:{role:'viewer',permissions:['read']}})
      case 'monitors': return route.fulfill({json:{items:[{id:'main',providerId:'demo',name:'Web'}]}})
      case 'providers': return route.fulfill({json:{items:[provider]}})
      case 'reports':
        requests.push(url.searchParams)
        return route.fulfill({json:{from:'2026-01-01T00:00:00Z',to:'2026-01-01T01:00:00Z',
          provenance:'StatusRook observed history',componentId:url.searchParams.get('componentId'),
          rows:[{monitorId:'main',name:'=Web',providerId:'demo',monitoredSeconds:3600,knownSeconds:3000,
            unknownSeconds:600,impactSeconds:1200,maintenanceSeconds:300,incidents:2,newIncidents:1,
            maintenanceEvents:1,coveragePercent:83.3}]}})
      default: return route.abort()
    }
  })
  await page.goto(origin + '/?view=reports')
  await expect(page.getByText(/20 min impacted/)).toBeVisible()
  expect(requests[0].get('preset')).toBe('24h')
  await page.getByRole('combobox',{name:'Provider',exact:true}).selectOption('demo')
  await page.getByRole('combobox',{name:'Component',exact:true}).selectOption('api')
  await page.getByLabel('Time window').selectOption('custom')
  await page.getByLabel('From (UTC)').fill('2023-01-01T00:00')
  await page.getByLabel('To (UTC)').fill('2026-01-01T01:00')
  await page.getByRole('button',{name:'Run report'}).click()
  await expect(page.getByText(/up to 366 days/)).toBeVisible()
  await page.getByLabel('From (UTC)').fill('2026-01-01T00:00')
  await page.getByRole('button',{name:'Run report'}).press('Enter')
  await expect(page.getByText(/83.3% coverage/)).toBeVisible()
  expect(requests[1].get('componentId')).toBe('api')
  expect(requests[1].get('from')).toBe('2026-01-01T00:00:00.000Z')
  const ready = page.waitForEvent('download')
  await page.getByRole('button',{name:'Download CSV'}).click()
  const csv = await readFile(await (await ready).path(),'utf8')
  expect(csv).toContain("'=Web")
  expect(csv).toContain('3600,3000,600,1200,300,2,1,1,83.3')
  expect(requests).toHaveLength(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('admin manages versioned OIDC bindings without changing the local password', async ({ page }) => {
  const writes = []
  let subject = null
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/' || url.pathname.startsWith('/assets/')) {
      const file = url.pathname.split('/').at(-1) || 'index.html'
      const body = await readFile('apps/app/src/web/' + file)
      return route.fulfill({body, contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html'})
    }
    const issuer = 'https://issuer.example.org'
    switch (url.pathname.split('/').at(-1)) {
      case 'setup': return route.fulfill({json:{claimed:true,oidc:true}})
      case 'session': return route.fulfill({json:{id:'admin',permissions:['read','operate','admin'],csrfToken:'csrf'}})
      case 'settings': return route.fulfill({json:{name:'Test',zone:'UTC',locks:{minimumPollFloor:60}}})
      case 'users': return route.fulfill({json:{items:[{id:'viewer',role:'viewer',enabled:true,email:'viewer@example.org'}]}})
      case 'identity':
        if (request.method() === 'GET') return route.fulfill({json:{issuer,subject},headers:{etag:'"' + writes.length + '"'}})
        subject = request.method() === 'DELETE' ? null : request.postDataJSON().subject
        writes.push([request.method(),request.headers()['if-match'],request.headers()['x-csrf-token'],subject])
        return subject ? route.fulfill({json:{issuer,subject}}) : route.fulfill({status:204})
      default: return route.abort()
    }
  })
  await page.goto(origin + '/?view=settings')
  const button = name => page.getByRole('button',{name,exact:true})
  for (const [value,label] of [['one','Bind subject'],['two','Replace subject']]) {
    await button('Manage single sign-on').click()
    await page.getByLabel('Exact subject').fill(value)
    await button(label).click()
    await expect(button(label)).toHaveCount(0)
  }
  await button('Manage single sign-on').click()
  await button('Remove binding').click()
  await expect(button('Remove binding')).toHaveCount(0)
  expect(writes).toEqual([['PUT','"0"','csrf','one'],['PUT','"1"','csrf','two'],['DELETE','"2"','csrf',null]])
})

test('README first alert with no providers and a simulated destination', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  const channels = []
  const deliveries = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === '/' || path.startsWith('/assets/')) {
      const file = path === '/' ? 'index.html' : path.split('/').at(-1)
      return route.fulfill({
        body: await readFile('apps/app/src/web/' + file),
        contentType: file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'text/html',
      })
    }
    if (path === '/api/v1/setup') return route.fulfill({ json: { claimed: true } })
    if (path === '/api/v1/session')
      return route.fulfill({ json: { permissions: ['read', 'operate', 'admin'], csrfToken: 'fixture', setup: { step: 'provider' } } })
    if (request.method() === 'POST') {
      expect(request.headers()['idempotency-key']).toBeTruthy()
      if (path === '/api/v1/channels') {
        const { kind, label, enabled } = request.postDataJSON()
        channels.push({ id: 'c1', kind, label, enabled })
        return route.fulfill({ status: 201, json: channels[0] })
      }
      expect(path).toBe('/api/v1/channels/c1/test')
      deliveries.push({ id: 'test1', channelId: 'c1', state: 'accepted', test: true, attemptCount: 1, createdAt: new Date().toISOString() })
      return route.fulfill({ status: 202, json: { id: 'test1' } })
    }
    const items = path.endsWith('/channels') ? channels : path.endsWith('/deliveries') ? deliveries : []
    return route.fulfill({ json: { items, nextCursor: null } })
  })
  await page.goto(origin + '/?view=providers')
  await page.getByRole('link', { name: 'Notifications' }).press('Enter')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Add destination').press('Enter')
  await page.getByLabel('Destination label').fill('Test room')
  await page.getByLabel('Protocol').selectOption('slack')
  await page.getByLabel('Secret webhook URL').fill('https://example.invalid/synthetic')
  await button('Save').press('Enter')
  await expect(button('Send test')).toBeVisible()
  expect(channels).toEqual([{ id: 'c1', kind: 'slack', label: 'Test room', enabled: true }])
  page.once('dialog', (dialog) => dialog.accept())
  await button('Send test').press('Enter')
  await expect(page.getByRole('article').filter({ hasText: 'Synthetic test' })).toContainText('accepted')
  expect(deliveries).toHaveLength(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
