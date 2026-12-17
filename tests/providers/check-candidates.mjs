// Manual one-shot checks of the checked-in candidate definitions. No scheduling.
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { definition } from '../../apps/collector/src/catalog/build.mjs'
import { parsers } from '../../apps/collector/src/adapters/registry.mjs'
import { request } from '../../apps/collector/src/poll/http.mjs'
import { evaluate } from '../../apps/collector/src/poll/result.mjs'
const root = new URL('../../providers/', import.meta.url)
const items = []
for (const category of (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name))
  for (const file of (await readdir(new URL(category + '/', root))).filter(f => f.endsWith('.json')))
    items.push(definition(await readFile(new URL(category + '/' + file, root)), category + '/' + file))
const args = process.argv.slice(2)
if (!args.length) console.log(items.map(i => i.id).sort().join('\n'))
else {
  if (process.env.CI || args.length !== 2 || args[0] !== '--once' ||
      (args[1] !== 'all' && !items.some(i => i.id === args[1]))) throw Error('Expected manual --once <id|all>')
  for (const item of items.filter(i => args[1] === 'all' || args[1] === i.id)) {
    const [source] = item.sources
    let result
    try {
      const response = await request(source, {}, AbortSignal.timeout(20000))
      const evaluated = evaluate({ source, horizon: source.staleAfterSeconds }, response, new Date(), parsers.get(source.adapter))
      result = evaluated.error ?? 'valid'
    } catch (error) {
      result = ['unsafe-body', 'redirect', 'wire-limit', 'decoded-limit'].includes(error.message) ? error.message : 'transport-error'
    }
    console.log(JSON.stringify({ provider: item.id, endpointSha256: createHash('sha256').update(source.endpoint).digest('hex'),
      utc: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), result }))
    if (result !== 'valid') process.exitCode = 1
  }
}
