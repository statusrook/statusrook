// Small synthetic drill only. Never point this at an existing installation.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const temporary = name => mkdtempSync(tmpdir() + '/statusrook-' + name + '-')
const vault = temporary('keys'), archive = temporary('archive')
const save = (file, data) => writeFileSync(file, data, { mode: 0o600, flag: 'wx' })
const project = 'restore-' + randomBytes(8).toString('hex')
const compose = (args, input) => execFileSync('docker', [
  'compose', '-p', project, '-f', 'tests/integration/compose.yml', ...args,
], { input, stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 32 * 1024 * 1024 })
const pg = (args, input) => compose(['exec', '-T', 'postgres', ...args], input)
const start = () => compose(['up', '-d', '--wait', 'postgres'])
const stop = () => compose(['down', '--volumes'])
const fixture = mode => JSON.parse(compose(['run', '--rm', '-T', '--no-deps', '-e', 'DELIVERY_PAUSED=true',
  'tests', 'node', 'tests/integration/restore-fixture.mjs', mode], readFileSync(vault + '/channel')))
function encrypt(dump) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', readFileSync(vault + '/backup'), nonce)
  const body = Buffer.concat([cipher.update(dump), cipher.final()])
  save(archive + '/dump.gcm', Buffer.concat([nonce, cipher.getAuthTag(), body]))
}
function decrypt(data) {
  const cipher = createDecipheriv('aes-256-gcm', readFileSync(vault + '/backup'), data.subarray(0, 12))
  cipher.setAuthTag(data.subarray(12, 28))
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()])
}
try {
  save(vault + '/channel', JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('base64') } }))
  save(vault + '/backup', randomBytes(32))
  compose(['build', 'tests'])
  start()
  const before = fixture('seed')
  pg(['psql','-U','postgres','-c','CREATE ROLE drill_backup LOGIN IN ROLE pg_read_all_data'])
  encrypt(pg(['pg_dump', '-U', 'drill_backup', '-Fc', 'statusrook']))
  stop() // Destroy the original tmpfs before provisioning a clean cluster.
  const began = Date.now()
  start()
  const data = readFileSync(archive + '/dump.gcm')
  data[28] ^= 1
  assert.throws(() => decrypt(data))
  const dump = decrypt(readFileSync(archive + '/dump.gcm'))
  pg(['pg_restore', '--list'], dump)
  pg(['pg_restore', '--exit-on-error', '--single-transaction', '-U', 'postgres', '-d', 'statusrook'], dump)
  const after = fixture('verify')
  assert.deepEqual(after, before)
  console.log(JSON.stringify({ before, after, recoveryMs: Date.now() - began, paused: true,
    decrypted: true, tamperRejected: true, roleDenials: 2 }))
} finally {
  rmSync(vault, { recursive: true, force: true })
  rmSync(archive, { recursive: true, force: true })
  compose(['down', '--volumes', '--rmi', 'local'])
}
