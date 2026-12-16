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
