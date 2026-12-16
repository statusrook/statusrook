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
for (const width of [360, 1200])
  test('catalog keyboard flow at ' + width + 'px', async ({ page }) => {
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
    await search.fill('absent')
    await search.press('Enter')
    await expect(page.getByText(/No matches/)).toBeVisible()
    await page.getByRole('link', { name: 'Clear filters' }).press('Enter')
    await search.fill('Nimbus')
    await page.getByRole('searchbox', { name: 'Category' }).fill('cloud')
    await page.getByRole('searchbox', { name: 'Region' }).fill('West')
    await page.getByRole('button', { name: 'Search' }).press('Enter')
    await expect(page).toHaveURL(/q=Nimbus&category=cloud&region=West/)
    const add = page.getByRole('button', { name: 'Add monitor' })
    await expect(add.last()).toBeDisabled()
    await page.getByRole('button', { name: 'Edit Old monitor' }).press('Enter')
    await expect(page.getByLabel('Enable monitoring')).not.toBeChecked()
    await expect(page.getByLabel('Enable monitoring')).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled()
    await page.keyboard.press('Escape')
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
