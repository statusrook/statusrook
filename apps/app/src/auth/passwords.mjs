import { Algorithm, hash, verify } from '@node-rs/argon2'
import { invalid, Problem } from '../api/problem.mjs'

const commonPassphrases = new Set([
  'passwordpassword', 'password123456789', '123456789012345', 'letmeinletmeinletmein',
  'qwertyuiopasdfgh', 'correcthorsebatterystaple',
])
let activeHashes = 0

async function withHashSlot(work) {
  if (activeHashes >= 2) throw new Problem(429, 'Password checks are busy')
  activeHashes++
  try {
    return await work()
  } finally {
    activeHashes--
  }
}

export function assertPassphrase(value) {
  if (typeof value !== 'string' || Array.from(value).length < 15 || Array.from(value).length > 128 ||
      commonPassphrases.has(value.toLowerCase())) throw invalid()
}

export function hashPassword(value) {
  assertPassphrase(value)
  return withHashSlot(() => hash(value, {
    algorithm: Algorithm.Argon2id, memoryCost: 19 * 1024, timeCost: 2, parallelism: 1,
  }))
}

export function verifyPassword({ hash: stored, password }) {
  return withHashSlot(() => verify(stored, password))
}
