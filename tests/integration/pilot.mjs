import { readFileSync } from 'node:fs'
import { build } from '../../apps/collector/src/catalog/build.mjs'

const count = value => Number.isSafeInteger(value) && value >= 0
const timed = (values, limit) => {
  if (!Array.isArray(values) || values.length !== 5 ||
      !values.every(value => value === null || (Number.isFinite(value) && value > 0)))
    throw new Error('Expected five positive timings or null for incomplete tasks')
  return values.filter(value => value !== null && value <= limit).length
}

export function report(catalog, evidence, review) {
  const approved = new Map(catalog.providers.map(p => [p.id, p.digest]))
  const end = Date.parse(evidence.end)
  if (!Number.isFinite(end) || end % 86400000 || end > Date.now() || end !== Date.parse(review.end))
    throw new Error('Expected matching, completed UTC windows')
  const qualified = new Set()
  let attempts = 0, failures = 0
  for (const p of evidence.providers) {
    if (p.days !== 7 || !approved.has(p.id) || approved.get(p.id) !== p.digest) continue
    if (qualified.has(p.id) || !count(p.attempts) || !count(p.failures) || p.attempts - p.failures < 7)
      throw new Error('Invalid provider evidence')
    qualified.add(p.id)
    attempts += p.attempts
    failures += p.failures
  }
  const setup = timed(review.setupSeconds, 600)
  const comprehension = timed(review.comprehensionSeconds, 30)
  const { falseRecoveries, openCritical, unintendedCalls } = review
  if (![falseRecoveries, openCritical, unintendedCalls].every(count)) throw new Error('Missing safety counts')
  return { end: new Date(end).toISOString(), providers: qualified.size, attempts, failures, setup, comprehension,
    falseRecoveries, openCritical, unintendedCalls,
    readyForReview: qualified.size >= 10 && setup >= 4 && comprehension >= 4 &&
      !falseRecoveries && !openCritical && !unintendedCalls && review.privateDeployment === true &&
      review.recoveriesReviewed === true && review.restoreVerified === true }
}

if (import.meta.main) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'))
  const catalog = await build()
  if (process.argv.length === 2) {
    console.log('Approved providers:', catalog.providers.length, 'of 10 required')
    if (catalog.providers.length < 10) process.exitCode = 1
  } else {
    const result = report(catalog, read(process.argv[2]), read(process.argv[3]))
    console.log(JSON.stringify(result))
    if (!result.readyForReview) process.exitCode = 1
  }
}
