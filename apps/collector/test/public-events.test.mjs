import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { feed } from '../src/adapters/xml.mjs'
import { definition } from '../src/catalog/build.mjs'
import { pollTracker } from '../src/poll/tracker.mjs'

const example = (await readFile(new URL('../../../docs/providers/adapters.md', import.meta.url), 'utf8'))
  .split('```yaml')[1].split('```')[0]
const endpoint = 'https://api.github.com/repos/example/status/issues'
function source(adapter, url = endpoint, coverage = 'events') {
  const yaml = example.replace('statuspage', adapter).replace('https://status.example.org/api/v2/summary.json', url)
    .replace('components, incidents, maintenance', 'incidents').replace('snapshot', coverage)
  return definition(Buffer.from(yaml), 'cloud/example-cloud.yaml').sources[0]
}

for (const adapter of ['aws', 'azure']) {
  test(adapter + ' public RSS preserves updates without account scope or recovery from silence', () => {
    assert.equal(source(adapter, 'https://example.org/public.rss').coverage, 'events')
    assert.throws(() => source(adapter, endpoint, 'snapshot'))
    const parse = items => feed(adapter)(Buffer.from('<rss><channel>' + items + '</channel></rss>'),
      { 'content-type': 'application/rss+xml' })
    const item = `<item><guid>event-1</guid><title>${adapter} example region</title>
      <pubDate>Thu, 01 Jan 2026 12:00:00 GMT</pubDate><description>Impact</description></item>`
    const [first] = parse(item).incidents
    const [updated] = parse(item.replace('12:00','13:00').replace('Impact','Resolved')).incidents
    assert.equal(first.key, updated.key)
    assert.notEqual(first.change, updated.change)
    assert.equal(updated.phase, 'open')
    assert.equal(updated.impact, 'unknown')
    assert.deepEqual(updated.scope, [])
    assert.deepEqual(parse(item).incidents, [first])
    assert.deepEqual(parse(''), { coverage: 'events', count: 0, incidents: [] })
    for (const bad of [item.replace('event-1',''), item.replace('GMT',''), '<entry/>',
      '<wrapper>' + item + '</wrapper>', item.replaceAll('title','name')]) assert.throws(() => parse(bad))
  })
}

const issue = number => ({ number, labels: [{ name: 'incident' }], state: 'open', closed_at: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' })
const full = offset => Array.from({ length: 30 }, (_, i) => issue(i + 1 + offset))
const job = { id: 'test', source: source('custom-api'), mapping_hash: 'test', horizon: 900, started: new Date() }
const reply = data => ({ status: 200, headers: { 'content-type': 'application/json', link: '<https://example.org/>; rel="next"' },
  body: Buffer.from(JSON.stringify(data)) })

function cycle() {
  const pending = new Map()
  const urls = []
  let generation = 0
  async function page(rows, overrides = {}) {
    const result = await pollTracker({ ...job, generation: ++generation, ...overrides }, pending,
      new AbortController().signal, async (source, validators) => {
        urls.push(source.endpoint)
        assert.deepEqual(validators, {})
        return reply(rows)
      })
    if (result.pending) pending.set(job.id, result.pending)
    return result
  }
  return { page, urls }
}

test('custom API pins the protocol, ignores supplied links and replays only complete cycles', async () => {
  for (const bad of [endpoint + '?token=a', endpoint.replace('api.github.com','example.org'), endpoint + '/1'])
    assert.throws(() => source('custom-api', bad))
  const { page, urls } = cycle()
  const last = [{ ...issue(31), pull_request: {} }, { ...issue(32), state: 'closed',
    closed_at: '2026-01-01T12:00:00Z', labels: [{name:'incident'}, {name:'resolved'}] }]
  assert.equal((await page(full(0))).result, undefined)
  const result = await page(last)
  assert.equal(result.result.count, 31)
  assert.equal(result.result.incidents.at(-1).phase, 'resolved')
  await page(full(0))
  assert.deepEqual(await page(last), result)
  assert.deepEqual(urls.map(url => new URL(url).searchParams.get('page')), ['1','2','1','2'])
  assert.ok(urls.every(url => url.startsWith(endpoint + '?')))
})

test('tracker rejects drift, overlap and overflow and restarts after missed leases', async () => {
  const { page, urls } = cycle()
  for (const bad of [{}, [{ ...issue(1), labels: [] }], [{ ...issue(1), state: 'closed', closed_at: issue(1).updated_at }],
    [issue(1),issue(1)], [{ ...issue(1), updated_at: 'invalid' }]])
    assert.equal((await page(bad)).error, 'invalid-payload')
  await page(full(0))
  assert.equal((await page([issue(30)])).error, 'invalid-payload')
  await page(full(0))
  await page(full(30))
  assert.equal((await page(full(60))).error, 'invalid-payload')
  await page(full(0))
  await page([], { generation: 100 })
  assert.match(urls.at(-1), /page=1$/)
})

test('tracker cancellation before or during transport discards pending data', async () => {
  const controller = new AbortController()
  let calls = 0
  const request = async (source, validators, signal) => {
    calls++
    assert.equal(signal, controller.signal)
    controller.abort()
    return reply(full(0))
  }
  for (let i = 0; i < 2; i++) {
    const pending = new Map([[job.id, { generation: 1n }]])
    await assert.rejects(pollTracker({ ...job, generation: 2 }, pending, controller.signal, request), { name: 'AbortError' })
    assert.equal(pending.size, 0)
  }
  assert.equal(calls, 1)
})
