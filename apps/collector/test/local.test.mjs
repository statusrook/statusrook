import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { htmlStatus } from '../src/adapters/html.mjs'
import { build, definition } from '../src/catalog/build.mjs'
import { runtimeCatalog, localCatalog } from '../src/catalog/local.mjs'
import { evaluate } from '../src/poll/result.mjs'

const yaml = (await readFile(new URL('../../../docs/providers/adapters.md', import.meta.url), 'utf8'))
  .split('```yaml')[1].split('```')[0]
const html = yaml.replace('statuspage', 'html').replace('components, incidents, maintenance','impact')
test('HTML is inert, requires permission and fails on missing, ambiguous or changed selectors', () => {
  const parse = value => definition(Buffer.from(value), 'cloud/example-cloud.yaml')
  assert.throws(() => parse(html))
  const source = parse(html.replace('    coverage:', '    htmlPermission: Synthetic permission only\n    coverage:')).sources[0]
  const render = input => evaluate({ source }, { status: 200, headers: { 'content-type': 'text/html' },
    body: Buffer.from(input) }, new Date(), htmlStatus)
  const status = '<output id="service-status">Degraded</output>'
  const active = '<script>globalThis.statusrookExecuted=true</script><img src="https://example.org/pixel"><iframe src="/page"></iframe>'
  assert.equal(render(active + status).result.impact, 'degraded')
  assert.equal(globalThis.statusrookExecuted, undefined)
  for (const input of [active, status + status, '<template>' + status + '</template>',
    status.replace('Degraded','New'), '<div>'.repeat(40) + status, 'a'.repeat(131073) + status])
    assert.equal(render(input).error, 'invalid-payload')
})

test('local discovery requires explicit exact hosts, caps files and isolates rejected entries', async t => {
  assert.deepEqual(await runtimeCatalog({}), await build())
  const root = await mkdtemp(join(tmpdir(), 'statusrook-mount-'))
  const dir = join(root, 'cloud')
  await mkdir(dir)
  t.after(async () => {
    await chmod(root, 0o700)
    await chmod(dir, 0o700)
    await rm(root, { recursive: true })
  })
  const stock = { providers: [{ id: 'stock', name: 'Reserved', sources: [] }] }
  const warnings = []
  const run = (hosts = 'example.org,status.example.org') => localCatalog(stock, root, hosts, w => warnings.push(w))
  const put = (id, bytes) => writeFile(join(dir, id + '.yaml'), bytes, { mode: 0o400 })
  const local = yaml.replace('example-cloud', 'local-demo')
  await put('local-demo', local)
  await put('local-invalid', '---')
  await put('local-large', 'a'.repeat(32769))
  await put('example-cloud', yaml)
  await put('local-conflict', local.replace('local-demo','local-conflict').replace('Example Cloud','Reserved'))
  await symlink('local-demo.yaml', join(dir, 'local-link.yaml'))
  assert.deepEqual(await run(), stock)
  await chmod(dir, 0o500)
  await chmod(root, 0o500)
  assert.equal((await run('example.org,*.example.org')).providers.length, 1)
  const catalog = await run()
  assert.deepEqual(catalog.providers.map(p => p.id), ['local-demo','stock'])
  assert.ok(warnings.length >= 5)
  assert.deepEqual(new Set(warnings), new Set(['local-provider-unavailable']))
  await chmod(dir, 0o700)
  for (let i = 0; i < 60; i++) await put('local-' + i, '')
  await chmod(dir, 0o500)
  assert.deepEqual(await run(), stock)
})
