import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import https from 'node:https'
import tls from 'node:tls'
import net from 'node:net'
import test from 'node:test'
import { dial } from '@statusrook/shared/network'
import { transports, validateDestination, signedRequest } from '../src/notifications/transports.mjs'
const host = 'sink.example.org'
const lookup = async () => '127.0.0.1'
const payload = { deliveryId: randomUUID(), type: 'opened', impact: 'major', test: false, providerId: 'demo' }
async function sink(t, make) {
  const dir = await mkdtemp(join(tmpdir(), 'statusrook-sink-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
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
      '/CN=' + host,
      '-addext',
      'subjectAltName=DNS:' + host,
      '-keyout',
      'key',
      '-out',
      'cert',
    ],
    { cwd: dir, stdio: 'pipe' },
  )
  const cert = await readFile(join(dir, 'cert'))
  const server = make({ cert, key: await readFile(join(dir, 'key')) })
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  return { port: server.address().port, ca: cert }
}
test('HTTPS receiver verifies the raw signed bytes and stable key, refuses redirect', async (t) => {
  const received = []
  const { port, ca } = await sink(t, (opts) =>
    https.createServer(opts, async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      received.push({ headers: req.headers, body: Buffer.concat(chunks) })
      res
        .writeHead(received.length === 1 ? 429 : 302, { 'Retry-After': '75', Location: '/redirect' })
        .end('discard')
    }),
  )
  const c = { url: 'https://' + host + '/notify', signingSecret: randomBytes(32).toString('hex') }
  const { webhook } = transports({
    lookup,
    httpsDial: (h, ip, signal, done) =>
      dial(h, ip, signal, done, (opts) => tls.connect({ ...opts, port, ca })),
  })
  const first = await webhook(c, payload, AbortSignal.timeout(5000))
  assert.equal(first.retryAfterSeconds, 75)
  assert.equal((await webhook(c, payload, AbortSignal.timeout(5000))).status, 302)
  assert.equal(received.length, 2)
  const seen = new Set()
  for (const { headers, body } of received) {
    const ts = headers['x-statusrook-timestamp'],
      id = headers['x-statusrook-id']
    assert.ok(Math.abs(Date.now() / 1000 - Number(ts)) < 5)
    assert.equal(
      headers['x-statusrook-signature'],
      'v1=' +
        createHmac('sha256', c.signingSecret)
          .update(ts + '.' + id + '.')
          .update(body)
          .digest('hex'),
    )
    assert.equal(id, JSON.parse(body).deliveryId)
    seen.add(id)
  }
  assert.equal(seen.size, 1)
  assert.deepEqual(received[0].body, received[1].body)
  assert.deepEqual(signedRequest(c, payload, 1).body, received[0].body)
  assert.throws(() => validateDestination('webhook', { ...c, url: 'https://localhost/a' }))
})
test('TLS mail sink refuses one permanently, retries transient only, no header injection or transcript', async (t) => {
  const ids = [],
    rcpts = []
  let retry = true
  const { port, ca } = await sink(t, (opts) =>
    tls.createServer(opts, (socket) => {
      socket.on('error', () => {})
      socket.write('220 sink ESMTP\r\n')
      let rest = '',
        data = false
      socket.on('data', (chunk) => {
        rest += chunk.toString()
        while (rest.includes('\r\n')) {
          const line = rest.slice(0, rest.indexOf('\r\n'))
          rest = rest.slice(line.length + 2)
          if (data && line !== '.') {
            if (/^message-id:/i.test(line)) ids.push(line)
            continue
          }
          data = false
          if (line.startsWith('RCPT')) {
            rcpts.push(line)
            if (line.includes('bad@')) {
              socket.write('550 private refusal\r\n')
              continue
            }
            if (line.includes('later@') && retry) {
              retry = false
              socket.write('450 later\r\n')
              continue
            }
          }
          if (line === 'DATA') {
            data = true
            socket.write('354 send\r\n')
            continue
          }
          if (line === 'QUIT') {
            socket.end('221 bye\r\n')
            return
          }
          socket.write('250 ok\r\n')
        }
      })
    }),
  )
  const c = {
    host,
    port: 465,
    tls: 'implicit',
    from: 'mail@example.org',
    to: ['ok@example.org', 'bad@example.org', 'later@example.org'],
  }
  const { smtp } = transports({ lookup, ca, smtpConnect: (opts) => net.connect({ ...opts, port }) })
  assert.throws(() => validateDestination('smtp', { ...c, from: c.from + '\r\nBcc: hidden@example.org' }))
  const a = await smtp(c, payload, AbortSignal.timeout(5000))
  assert.deepEqual(a.slots, { 0: 'accepted', 1: 'permanent', 2: 'transient' })
  const b = await smtp(c, payload, AbortSignal.timeout(5000), a.slots)
  assert.deepEqual(b.slots, { 0: 'accepted', 1: 'permanent', 2: 'accepted' })
  assert.doesNotMatch(JSON.stringify(b), /example.org|private refusal/)
  assert.equal(rcpts.length, 4)
  assert.equal(ids.length, 2)
  assert.ok(ids[0].includes(payload.deliveryId + '.0@'))
  await smtp({ ...c, to: c.to.slice(0, 1) }, payload, AbortSignal.timeout(5000))
  assert.equal(ids[2], ids[0])
  const wrong = await smtp(
    { ...c, host: 'other.example.org', to: c.to.slice(0, 1) },
    payload,
    AbortSignal.timeout(5000),
  )
  assert.equal(wrong.error, 'certificate')
  assert.equal(rcpts.length, 5)
})

test('STARTTLS refusal never sends credentials or message content', async (t) => {
  const commands = []
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.write('220 sink ESMTP\r\n')
    socket.on('data', (chunk) => {
      const line = chunk.toString()
      commands.push(line)
      if (line.startsWith('EHLO')) socket.write('250-sink\r\n250 AUTH PLAIN\r\n')
      else socket.end('500 TLS unavailable\r\n')
    })
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  const { smtp } = transports({
    lookup,
    smtpConnect: (opts) => net.connect({ ...opts, port: server.address().port }),
  })
  const result = await smtp(
    {
      host,
      port: 587,
      tls: 'starttls',
      from: 'sender@example.org',
      to: ['inbox@example.org'],
      username: 'fixture',
      password: randomBytes(32).toString('hex'),
    },
    payload,
    AbortSignal.timeout(5000),
  )
  assert.notEqual(result.status, 250)
  assert.ok(commands[0].startsWith('EHLO'))
  assert.doesNotMatch(commands.join(''), /AUTH|MAIL FROM|RCPT TO|DATA/)
})

test('chat receivers require confirmation, cap content, suppress mentions and preserve signed workflow URLs', async (t) => {
  const messages = []
  const replies = [
    [200, 'ok'],
    [410, 'gone'],
    [429, 'slow'],
    [200, 'no'],
    [200, '{"id":"123"}'],
    [204, ''],
    [429, '{"retry_after":7.5}'],
    [202, ''],
  ]
  const { port, ca } = await sink(t, (opts) =>
    https.createServer(opts, async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      messages.push([req.url, JSON.parse(Buffer.concat(chunks))])
      const [code, body] = replies.shift()
      res
        .writeHead(
          code,
          code === 429
            ? { 'retry-after': '5' }
            : { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '2.5' },
        )
        .end(body)
    }),
  )
  const send = transports({
    lookup,
    httpsDial: (_, ip, signal, done) =>
      dial(host, ip, signal, done, (opts) => tls.connect({ ...opts, port, ca })),
  })
  const url = {
    slack: 'https://hooks.slack.com/services/T/B/secret',
    discord: 'https://discord.com/api/webhooks/123/test',
    teams:
      'https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?sp=%2Ftriggers&sig=fixture',
  }
  const deliver = (k, providerId = '<!channel>&@here') =>
    send[k]({ url: url[k] }, { ...payload, providerId }, AbortSignal.timeout(5000))
  assert.equal((await deliver('slack')).status, 200)
  const text = 'StatusRook opened · <!channel>&＠here · major\nDelivery ' + payload.deliveryId
  assert.deepEqual(messages[0][1], {
    text: text.replace('<!channel>&', '&lt;!channel&gt;&amp;'),
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,
    blocks: [{ type: 'section', text: { type: 'plain_text', text, emoji: false } }],
  })
  assert.equal((await deliver('slack')).status, 410)
  assert.equal((await deliver('slack')).retryAfterSeconds, 5)
  assert.equal((await deliver('slack')).error, 'unconfirmed')
  assert.deepEqual(await deliver('discord', 'x'.repeat(5000)), { status: 200, retryAfterSeconds: 2.5 })
  assert.equal(messages[4][0], '/api/webhooks/123/test?wait=true')
  assert.deepEqual(messages[4][1].allowed_mentions, { parse: [] })
  assert.ok(messages[4][1].embeds[0].description.length < 1100)
  assert.equal((await deliver('discord')).error, 'unconfirmed')
  assert.equal((await deliver('discord')).retryAfterSeconds, 7.5)
  assert.equal((await deliver('teams')).status, 202)
  assert.ok(messages[7][0].endsWith('?sp=%2Ftriggers&sig=fixture'))
  assert.equal(messages[7][1].attachments[0].content.body[0].text, text)
  for (const k of Object.keys(url))
    assert.throws(() => validateDestination(k, { url: url[k].replace('.com/', '.com.example.org/') }))
})
