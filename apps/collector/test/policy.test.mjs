import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { build, definition, hash } from '../src/catalog/build.mjs'
import { dial, read, resolve } from '../src/poll/http.mjs'
import { publicUrl } from '../src/poll/url.mjs'
import { conditional, evaluate, schedule } from '../src/poll/result.mjs'

const yaml = (await readFile(new URL('../../../docs/providers/adapters.md', import.meta.url), 'utf8'))
  .split('```yaml')[1]
  .split('```')[0]
const parse = (text, file = 'cloud/example-cloud.yaml') => definition(Buffer.from(text), file)
test('strict YAML, schema and path policy', () => {
  assert.equal(parse(yaml).id, 'example-cloud')
  assert.throws(() => parse(yaml, 'developer/example-cloud.yaml'))
  for (const bad of [
    'id: demo',
    '---\na: test',
    '$ref: https://example.org',
    'constructor: null',
    'x: &anchor yes\ny: *anchor',
    'prototype: true',
    '<<: {}',
    'x: ' + '['.repeat(15) + ']'.repeat(15),
  ]) {
    assert.throws(() => parse(yaml + bad))
  }
  for (const bad of ['!!str Example Cloud', '&x Example Cloud', '*x']) {
    assert.throws(() => parse(yaml.replace('Example Cloud', bad)))
  }
  assert.throws(() => parse(yaml.replace('900', '400')))
  assert.throws(() => parse(yaml + ' '.repeat(32768)))
  assert.throws(() => parse(Buffer.from([255])))
})

test('deterministic reviewed manifest, global names and endpoints', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sr-catalog-'))
  t.after(() => rm(dir, { recursive: true }))
  await mkdir(join(dir, 'cloud'))
  await writeFile(join(dir, 'cloud/example-cloud.yaml'), yaml)
  await assert.rejects(build(dir, {}), /unapproved/)
  const approvals = { 'example-cloud': hash(parse(yaml)) }
  assert.equal(JSON.stringify(await build(dir, approvals)), JSON.stringify(await build(dir, approvals)))
  const file = 'cloud/another.yaml'
  const second = yaml.replace('example-cloud', 'another').replace('Example Cloud', 'Another Cloud')
  for (const text of [second.replace('[Example]', '[EXAMPLE]'), second.replace('[Example]', '[Other]')]) {
    await writeFile(join(dir, file), text)
    await assert.rejects(build(dir, { ...approvals, another: hash(parse(text, file)) }), /collision/)
  }
})

const signal = new AbortController().signal
test('reject ambiguous URLs and mixed DNS before dialing', async () => {
  for (const host of [
    '127.0.0.1',
    '0x7f000001',
    '[::1]',
    'metadata.google.internal',
    'a.local',
    'example.org:80',
    'u@example.org',
    'example.org/#',
    'example.org/../',
    'example.org/%2f',
  ]) {
    assert.throws(() => publicUrl('https://' + host))
  }
  for (const bad of [
    '10.0.0.1',
    '169.254.169.254',
    '::ffff:8.8.8.8',
    '2001:db8::1',
    'fe80::1',
    'fc00::1',
    '168.63.129.16',
  ]) {
    await assert.rejects(
      resolve('example.org', signal, { resolve4: async () => ['8.8.8.8'], resolve6: async () => [bad] }),
      /unsafe/,
    )
  }
})

test('pin IP, preserve SNI, require certificate and matching peer', async () => {
  const socket = (remoteAddress, authorized) =>
    new Promise((accept, reject) => {
      dial(
        'example.org',
        '8.8.8.8',
        signal,
        (err, s) => (err ? reject(err) : accept(s)),
        (options) => {
          assert.equal(options.servername, 'example.org')
          assert.equal(options.host, '8.8.8.8')
          assert.equal(options.rejectUnauthorized, true)
          const stream = Object.assign(new EventEmitter(), { remoteAddress, authorized, destroy() {} })
          queueMicrotask(() => stream.emit('secureConnect'))
          return stream
        },
      )
    })
  await socket('8.8.8.8', true)
  await assert.rejects(socket('8.8.4.4', true), /unsafe-peer/)
  await assert.rejects(socket('8.8.8.8', false), /unsafe-peer/)
})

test('no redirects, truncated, large or overinflated data', async () => {
  const stream = (statusCode, body, headers = {}, complete = true) =>
    read(Object.assign(Readable.from([body]), { statusCode, headers, complete }), signal)
  const large = Buffer.alloc(2097153)
  await assert.rejects(stream(302, large), /redirect/)
  await assert.rejects(stream(200, large), /wire-limit/)
  await assert.rejects(stream(200, gzipSync(large), { 'content-encoding': 'gzip' }), /decoded-limit/)
  await assert.rejects(stream(200, Buffer.from('partial'), {}, false), /truncated/)
  assert.equal((await stream(200, Buffer.from('ok'))).body.toString(), 'ok')
})

test('mismatched baseline, quarantine, jitter and backoff', () => {
  const now = new Date()
  const job = {
    base: 300,
    errors: 2,
    denied: 2,
    etag: '"old"',
    last_valid: now,
    snapshot_hash: Buffer.alloc(32),
    baseline_hash: 'old',
    mapping_hash: 'new',
  }
  assert.deepEqual(conditional(job), {})
  assert.equal(evaluate(job, { status: 304, headers: {} }, now).error, 'invalid-304')
  const failure = schedule(job, { error: 'http-403' }, now, () => 0.5)
  assert.equal(failure.denied, 3)
  assert.equal(+failure.due - now, 2520000)
  assert.equal(+schedule(job, {}, now, () => 0.5).due - now, 315000)
})

test('real TLS handshake sends the reviewed name and rejects a different certificate name', async (t) => {
  const { execFileSync } = await import('node:child_process')
  const tls = await import('node:tls')
  const dir = await mkdtemp(join(tmpdir(), 'sr-tls-'))
  t.after(() => rm(dir, { recursive: true }))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=feed.example.org',
      '-addext',
      'subjectAltName=DNS:feed.example.org',
      '-keyout',
      'key',
      '-out',
      'cert',
    ],
    { cwd: dir, stdio: 'pipe' },
  )
  const ca = await readFile(join(dir, 'cert'))
  const server = tls.createServer({ key: await readFile(join(dir, 'key')), cert: ca })
  t.after(() => server.close())
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const handshake = (host) =>
    new Promise((accept, reject) => {
      dial(
        host,
        '127.0.0.1',
        signal,
        (err, socket) => (err ? reject(err) : accept(socket)),
        (options) => tls.connect({ ...options, port: server.address().port, ca }),
      )
    })
  const socket = await handshake('feed.example.org')
  assert.equal(socket.authorized, true)
  socket.destroy()
  await assert.rejects(handshake('other.example.org'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
})

test('JSON provider files use the runtime schema and reject invalid JSON or mismatched filenames', async () => {
  const item = (await build()).providers.find(p => p.id === 'cloudflare')
  const bytes = await readFile(new URL('../../../providers/network/cloudflare.json', import.meta.url))
  assert.equal(definition(bytes, 'network/cloudflare.json').sources[0].endpoint, item.sources[0].endpoint)
  assert.throws(() => definition(bytes, 'network/github.json'))
  assert.throws(() => definition(Buffer.from(bytes.toString().replace('"schemaVersion": 1', '"schemaVersion": 1,')), 'network/cloudflare.json'))
  assert.throws(() => definition(Buffer.from(bytes.toString().replace('"id": "cloudflare"', '"id": "cloudflare", "id": "cloudflare"')), 'network/cloudflare.json'))
})
