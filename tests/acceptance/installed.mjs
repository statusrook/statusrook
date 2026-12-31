// Opt-in smoke test for an existing, trusted test instance. Never use production credentials.
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import https from 'node:https'
import { chromium, expect } from '@playwright/test'

const credentialsPath = process.env.STATUSROOK_TEST_CREDENTIALS
assert.ok(credentialsPath, 'Set STATUSROOK_TEST_CREDENTIALS to a private JSON file outside the checkout')
const checkout = fileURLToPath(new URL('../../', import.meta.url))
assert.ok(!realpathSync(credentialsPath).startsWith(checkout), 'Keep test credentials outside the checkout')
assert.equal(statSync(credentialsPath).mode & 0o077, 0, 'Test credentials must be private to their owner')
const credentials = JSON.parse(readFileSync(credentialsPath, 'utf8'))
const origin = new URL(credentials.url).origin
assert.equal(new URL(origin).protocol, 'https:')
assert.ok(credentials.email && credentials.password)
const ca = process.env.STATUSROOK_TEST_CA ? readFileSync(process.env.STATUSROOK_TEST_CA) : undefined
// Validate the actual HTTPS endpoint before permitting a browser exception for a local CA.
await new Promise((resolve, reject) => {
  const request = https.get(origin + '/api/v1/ready', { ca, timeout: 10000 }, response => {
    response.resume()
    response.statusCode === 200 ? resolve() : reject(new Error('Readiness failed'))
  })
  request.on('error', reject)
  request.on('timeout', () => request.destroy(new Error('Readiness timed out')))
})

const browser = await chromium.launch()
let context
try {
  context = await browser.newContext({ ignoreHTTPSErrors: Boolean(ca), viewport: { width: 1200, height: 900 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  // This test never navigates to a third-party site or follows an external link.
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(origin)
  await page.getByLabel('Email', { exact: true }).fill(credentials.email)
  await page.getByLabel('Passphrase', { exact: true }).fill(credentials.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  const sessionResponse = await context.request.get(origin + '/api/v1/session')
  assert.equal(sessionResponse.status(), 200)
  assert.match(sessionResponse.headers()['cache-control'], /no-store/)
  const session = await sessionResponse.json()
  assert.ok(session.permissions.includes('admin'))
  const cookie = (await context.cookies()).find(c => c.name.startsWith('__Host-'))
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax')
  const blocked = await context.request.post(origin + '/api/v1/setup/skip-smtp', { data: {} })
  assert.equal(blocked.status(), 403, 'A write without Origin and CSRF must fail')
  const anonymous = await browser.newContext({ ignoreHTTPSErrors: Boolean(ca) })
  try {
    assert.equal((await anonymous.request.get(origin + '/api/v1/overview')).status(), 401)
  } finally { await anonymous.close() }

  if (session.setup?.step === 'smtp') {
    await page.getByRole('button', { name: 'Skip SMTP and choose a provider', exact: true }).click()
  }
  await page.goto(origin + '/?view=overview')
  await expect(page.getByText('Live updates connected', { exact: true })).toBeVisible()
  await page.goto(origin + '/?view=providers')
  await expect(page.getByRole('article')).toHaveCount(101)
  await page.getByRole('searchbox', { name: 'Name, alias or ID' }).fill('cloudflare')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const card = page.getByRole('article', { name: 'Cloudflare', exact: true })
  await expect(card).toBeVisible()
  const toggle = card.getByRole('switch', { name: 'Monitor Cloudflare', exact: true })
  let existing = false, cursor = null
  const cursors = new Set()
  do {
    const response = await context.request.get(origin + '/api/v1/monitors?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))
    assert.equal(response.status(), 200)
    const result = await response.json()
    existing ||= result.items.some(m => m.providerId === 'cloudflare')
    cursor = result.nextCursor
    assert.ok(!cursor || !cursors.has(cursor), 'Repeated monitor cursor')
    cursors.add(cursor)
  } while (cursor && !existing)
  if (!existing) {
    // A fresh test instance retains this monitor for the human walkthrough.
    await toggle.click()
    if (session.setup?.step !== 'complete') {
      await page.waitForURL(origin + '/?view=overview')
      await page.goto(origin + '/?view=providers&q=cloudflare')
    }
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  }
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  await card.getByRole('button', { name: 'Edit Cloudflare', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto(origin + '/?view=notifications')
  await page.getByRole('button', { name: 'Add destination', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'New destination', exact: true })).toBeVisible()
  await expect(page.getByLabel('Destination label', { exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  assert.deepEqual(errors, [])
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  console.log(JSON.stringify({ ready: true, signIn: true, secureCookie: true, csrfDenied: true,
    anonymousDenied: true, providers: 101, providerUi: true, widths: [320, 1200],
    notificationsUi: true, liveStream: true, signOut: true, externalDeliveryTested: false }))
} catch (error) {
  const message = String(error.stack ?? error).replaceAll(credentials.password, '[REDACTED]').replaceAll(credentials.email, '[REDACTED]')
  console.error(message)
  process.exitCode = 1
} finally {
  await context?.close()
  await browser.close()
}
