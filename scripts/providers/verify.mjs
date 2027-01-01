import { setTimeout as sleep } from 'node:timers/promises'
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

// Use production HTTP limits and parsing. CI can retry transient connection and gateway failures within a three-attempt budget.
export async function probeProvider(provider, { transport = request, now = () => new Date(), retryTransport = false, delay = sleep } = {}) {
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
    let attempts = 0
    do {
      attempts++
      delete result.transportCode
      delete result.httpStatus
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
        const networkCodes = ['ABORT_ERR', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ESERVFAIL', 'ETIMEOUT', 'ENOTFOUND']
        if (networkCodes.includes(error.code)) result.transportCode = error.code
        else if (error.name === 'TimeoutError') result.transportCode = 'TIMEOUT'
        result.result = ['unsafe-body', 'redirect', 'wire-limit', 'decoded-limit', 'truncated'].includes(error.message)
          ? error.message : 'transport-error'
      }
      // Never retry sooner than an upstream asked. A Retry-After response stays a failure.
      const unavailable = ['http-502', 'http-503', 'http-504'].includes(result.result) && !result.retryAfter
      const retryable = unavailable || (result.result === 'transport-error' && result.transportCode)
      if (!retryTransport || !retryable || attempts >= Math.min(3, source.requestsPerHour) || source.requestsPerHour < 2) break
      await delay(5000)
    } while (true)
    if (retryTransport) result.attempts = attempts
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
