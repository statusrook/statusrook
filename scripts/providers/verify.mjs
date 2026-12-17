import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { definition } from '../../apps/collector/src/catalog/build.mjs'
import { parsers } from '../../apps/collector/src/adapters/registry.mjs'
import { request } from '../../apps/collector/src/poll/http.mjs'
import { evaluate } from '../../apps/collector/src/poll/result.mjs'
import { pollTracker } from '../../apps/collector/src/poll/tracker.mjs'

export async function loadProvider(file) {
  const path = await realpath(file)
  if (!path.endsWith('.json')) throw Error('Expected a provider JSON file')
  const bytes = await readFile(path)
  // definition() enforces JSON, duplicate keys, schema, category, ID and URL policy.
  return definition(bytes, basename(dirname(path)) + '/' + basename(path))
}

// One attempt per source. Use the same HTTP limits and parser as production.
export async function probeProvider(provider, { transport = request, now = () => new Date() } = {}) {
  const results = []
  const hosts = new Set()
  for (const source of provider.sources) {
    const result = { provider: provider.id, source: source.key, adapter: source.adapter, utc: now().toISOString() }
    const host = new URL(source.endpoint).origin
    // Multi-source configs sharing a host require separate spaced checks.
    if (hosts.has(host)) {
      results.push({ ...result, result: 'host-budget', message: 'Run sources at their minimum spacing' })
      continue
    }
    hosts.add(host)
    const parser = parsers.get(source.adapter)
    if (!parser && source.adapter !== 'custom-api') {
      results.push({ ...result, result: 'unsupported-adapter' })
      continue
    }
    const signal = AbortSignal.timeout(20000)
    try {
      const job = { source, horizon: source.staleAfterSeconds, id: provider.id + '/' + source.key,
        generation: '1', mapping_hash: 'manual-probe', started: now() }
      let evaluated
      if (source.adapter === 'custom-api') {
        evaluated = await pollTracker(job, new Map(), signal, transport)
      } else {
        const response = await transport(source, {}, signal)
        evaluated = evaluate(job, response, now(), parser)
        result.httpStatus = response.status
      }
      result.result = evaluated.error ?? (evaluated.pending ? 'pagination-pending' : 'valid')
      if (evaluated.result) {
        result.coverage = evaluated.result.coverage
        result.count = evaluated.result.count
        if (evaluated.result.deferredCount) result.deferredItems = evaluated.result.deferredCount
      }
      if (evaluated.retryAt) result.retryAfter = evaluated.retryAt.toISOString()
    } catch (error) {
      result.result = ['unsafe-body', 'redirect', 'wire-limit', 'decoded-limit', 'truncated'].includes(error.message)
        ? error.message : 'transport-error'
    }
    results.push(result)
  }
  return results
}

export async function main(args) {
  const schemaOnly = args[0] === '--schema-only'
  const files = schemaOnly ? args.slice(1) : args
  if (files.length !== 1) throw Error('Usage: node scripts/providers/verify.mjs [--schema-only] providers/category/id.json')
  const provider = await loadProvider(files[0])
  if (schemaOnly) {
    console.log(JSON.stringify({ provider: provider.id, result: 'schema-valid' }))
    return
  }
  const results = await probeProvider(provider)
  for (const result of results) console.log(JSON.stringify(result))
  if (results.some(r => r.result !== 'valid')) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(() => {
    console.error('Provider verification failed. Check JSON syntax, schema, category/filename and public HTTPS URLs.')
    process.exitCode = 1
  })
