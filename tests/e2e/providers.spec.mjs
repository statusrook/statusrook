import { test, expect } from '@playwright/test'
import { fixture, origin, catalog } from './provider-fixture.mjs'

for (const width of [320, 1200]) test('provider catalog, quick monitoring and scoped editing at ' + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  const state = await fixture(page)
  await page.goto(origin + '/?view=providers')
  await expect(page.getByRole('article')).toHaveCount(catalog.length)
  expect(state.pageTwo).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByLabel('Name, alias or ID').fill('cloudflare')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const card = page.getByRole('article', { name: 'Cloudflare', exact: true })
  await expect(card).toBeVisible()
  await card.getByRole('switch', { name: 'Monitor Cloudflare', exact: true }).click()
  await expect(card.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
  await expect(card.getByRole('switch')).toBeFocused()
  expect(state.writes[0].body).toMatchObject({ providerId: 'cloudflare', enabled: true, components: [], regions: [], includeUnspecified: true })
  expect(state.writes[0].headers['x-csrf-token']).toBe('fixture')
  expect(state.writes[0].headers['idempotency-key']).toBeTruthy()
  await expect(card.getByText('Waiting for first poll', { exact: true })).toBeVisible()
  state.ready = true
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await expect(card.getByText('Operational', { exact: true })).toBeVisible()
  state.discovered = [{ kind: 'component', id: '00000000-0000-4000-8000-000000000002', name: 'Newly discovered API', retired: false }]
  await card.getByRole('button', { name: 'Edit Cloudflare' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByLabel('Newly discovered API')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card.getByRole('button', { name: 'Edit Cloudflare' })).toBeFocused()
  await card.getByRole('switch').click()
  await expect(card.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  expect(state.writes.at(-1).headers['if-match']).toBe('"1"')
  expect(state.writes.at(-1).body.includeUnspecified).toBe(true)
  await card.getByRole('switch').click()
  await expect(card.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
  expect(state.writes.at(-1).headers['if-match']).toBe('"2"')
  expect(state.monitors).toHaveLength(1)
})

test('viewers cannot toggle and retired providers cannot create monitors', async ({ page }) => {
  await fixture(page, { viewer: true })
  await page.goto(origin + '/?view=providers&q=cloudflare')
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('switch')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add monitor' })).toHaveCount(0)
})

test('conflicting writes and unavailable catalog remain explicit', async ({ page }) => {
  const state = await fixture(page)
  state.reject = true
  await page.goto(origin + '/?view=providers&q=cloudflare')
  const toggle = page.getByRole('switch', { name: 'Monitor Cloudflare' })
  await toggle.click()
  await expect(page.getByRole('alert')).toContainText('Monitor changed')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toggle).toBeDisabled()
  state.failCatalog = true
  await page.reload()
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await expect(page.getByRole('switch')).toHaveCount(0)
})

test('retired provider is readable with monitoring creation disabled', async ({ page }) => {
  await fixture(page, { retired: true })
  await page.goto(origin + '/?view=providers&q=cloudflare')
  await expect(page.getByRole('switch')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Add monitor' })).toBeDisabled()
  await expect(page.getByText('Provider unavailable', { exact: true })).toBeVisible()
})

test('first-poll failures, unknown coverage and expired data never appear operational', async ({ page }) => {
  await page.clock.install()
  const state = await fixture(page)
  state.monitors = [{ id: 'scope', name: 'Cloudflare', providerId: 'cloudflare', version: 1,
    enabled: true, components: [], regions: [], includeUnspecified: true }]
  state.freshness = 'unavailable'
  await page.goto(origin + '/?view=providers&q=cloudflare')
  await expect(page.getByText('Polling unavailable', { exact: true })).toBeVisible()
  await expect(page.getByText('Operational', { exact: true })).toHaveCount(0)
  state.freshness = 'fresh'
  state.ready = false
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await expect(page.getByText('Waiting for first poll', { exact: true })).toBeVisible()
  state.ready = true
  state.impact = 'unknown'
  state.coverage = 'unknown'
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await expect(page.getByText('Availability unknown', { exact: true })).toBeVisible()
  state.impact = 'operational'
  state.coverage = 'complete'
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await expect(page.getByText('Operational', { exact: true })).toBeVisible()
  await page.clock.fastForward(601000)
  await expect(page.getByText('Stale data', { exact: true })).toBeVisible()
})

test('provider pause preserves scoped monitor configuration and versions', async ({ page }) => {
  const state = await fixture(page)
  state.monitors = [1, 2].map(n => ({ id: 'scope-' + n, name: 'Scope ' + n, providerId: 'cloudflare',
    version: n, enabled: true, components: ['component-' + n], regions: [], includeUnspecified: false, intervalSeconds: 900 }))
  await page.goto(origin + '/?view=providers&q=cloudflare')
  await page.getByRole('switch', { name: 'Monitor Cloudflare' }).click()
  await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  expect(state.writes).toHaveLength(2)
  expect(state.writes.map(w => w.headers['if-match'])).toEqual(['"1"', '"2"'])
  expect(state.writes.map(w => w.body.components)).toEqual([['component-1'], ['component-2']])
  expect(state.writes.every(w => w.body.intervalSeconds === 900 && w.body.enabled === false)).toBe(true)
})

test('scheduled status refresh shows the first successful poll without a page reload', async ({ page }) => {
  await page.clock.install()
  const state = await fixture(page)
  state.monitors = [{ id: 'auto', name: 'Cloudflare', providerId: 'cloudflare', version: 1,
    enabled: true, components: [], regions: [], includeUnspecified: true }]
  await page.goto(origin + '/?view=providers&q=cloudflare')
  await expect(page.getByText('Waiting for first poll', { exact: true })).toBeVisible()
  state.ready = true
  await page.clock.fastForward(15001)
  await expect(page.getByText('Operational', { exact: true })).toBeVisible()
})
