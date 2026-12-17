import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from '../../apps/collector/src/catalog/build.mjs'
import { probeProvider } from '../../scripts/providers/verify.mjs'

// Deliberately live, blocking build checks. Unit tests remain deterministic.
const catalog = await build()
test('live catalog contains providers to check', () => assert.ok(catalog.providers.length > 0))
for (const provider of catalog.providers) {
  test('live provider ' + provider.id, { timeout: 10000 + provider.sources.length * 70000 }, async t => {
    const results = await probeProvider(provider, { retryTransport: true })
    for (const result of results) {
      if (result.attempts > 1) t.diagnostic(JSON.stringify(result))
      assert.equal(result.result, 'valid', JSON.stringify(result))
    }
  })
}
