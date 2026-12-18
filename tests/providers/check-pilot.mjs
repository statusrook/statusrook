// Explicit one-shot review only. No timers, retries, catalog writes or payload logs.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { definition } from '../../apps/collector/src/catalog/build.mjs'
import { evaluate } from '../../apps/collector/src/poll/result.mjs'
import { request } from '../../apps/collector/src/poll/http.mjs'
import { summary } from '../../apps/collector/src/adapters/statuspage.mjs'
import { feed } from '../../apps/collector/src/adapters/xml.mjs'
import { googleCloud, instatusSummary } from '../../apps/collector/src/adapters/cloud.mjs'

const hash = (text) => createHash('sha256').update(text).digest('hex')
const parsers = { statuspage: summary, atom: feed('atom'), gcp: googleCloud, instatus: instatusSummary }
const script = fileURLToPath(new URL('./pilots.py', import.meta.url))
const pilots = JSON.parse(execFileSync('python3', [script])).map(({ draft, accepted }) => {
  const { id, sources } = definition(Buffer.from(JSON.stringify(draft)), draft.category + '/' + draft.id + '.yaml')
  if (accepted || sources.length !== 1 || !Object.hasOwn(parsers, sources[0].adapter))
    throw new Error('Unexpected pilot definition')
  return { id, source: sources[0] }
})
// Pin the reviewed ID/URL pairs independently of edits to the discovery register.
const inventory = pilots.map(({ id, source }) => id + ' ' + source.endpoint).join('\n')
if (hash(inventory) !== 'a3851411a7ebf27cecf39a2a51f802a2be1062ed681e3e551e388ac939de77b2')
  throw new Error('Review changed endpoints before probing')

const [mode, target, ...extra] = process.argv.slice(2)
const selected = pilots.filter(({ id }) => target === 'all' || target === id)
if (!mode) console.log(inventory)
else if (mode !== '--once' || !selected.length || extra.length || process.env.CI)
  throw new Error('Expected a manual --once <pilot-id|all>')
else {
  for (const { id, source } of selected) {
    const utc = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
    let result
    try {
      const response = await request(source, {}, AbortSignal.timeout(20000))
      const review = evaluate({ source, horizon: source.staleAfterSeconds }, response, new Date(), parsers[source.adapter])
      result = review.error ?? 'valid'
      if (review.retryAt) console.error(id, 'retry after', review.retryAt.toISOString())
    } catch (error) {
      result = ['unsafe-body', 'wire-limit', 'decoded-limit', 'redirect', 'truncated'].includes(error.message)
        ? error.message : 'transport-error'
    }
    console.log(JSON.stringify({ provider: id, endpointSha256: hash(source.endpoint), utc, result }))
    if (result !== 'valid') process.exitCode = 1
  }
}
