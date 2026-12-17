import { chatKinds, chatUrl, chatMessage, confirmation } from './chat.mjs'
import tls from 'node:tls'
import { createHmac } from 'node:crypto'
import { Agent, request } from 'node:https'
import { connect } from 'node:net'
import { createTransport } from 'nodemailer'
import { publicUrl, resolve, dial } from '@statusrook/shared/network'

const email = /^[a-zA-Z0-9_+.-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/
function check(condition) {
  if (!condition) throw new Error('configuration')
}
function clean(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 2048 && !/[\x00-\x1f\x7f]/.test(text)
}
export function validateDestination(kind, c) {
  check(c && typeof c === 'object' && !Array.isArray(c))
  if (chatKinds.includes(kind)) {
    check(Object.keys(c).length === 1 && clean(c.url))
    return chatUrl(kind, c.url).hostname
  }
  if (kind === 'webhook') {
    check(Object.keys(c).every((k) => ['url', 'signingSecret'].includes(k)))
    check(clean(c.signingSecret) && Buffer.byteLength(c.signingSecret) >= 32 && clean(c.url))
    return publicUrl(c.url).hostname
  }
  check(
    kind === 'smtp' &&
      Object.keys(c).every((k) => ['host', 'port', 'tls', 'from', 'to', 'username', 'password'].includes(k)),
  )
  check(clean(c.host) && /^[a-zA-Z0-9.-]+$/.test(c.host))
  check((c.port === 465 && c.tls === 'implicit') || (c.port === 587 && c.tls === 'starttls'))
  check((c.username === undefined && c.password === undefined) || (clean(c.username) && clean(c.password)))
  check(Array.isArray(c.to) && c.to.length > 0 && c.to.length <= 20)
  for (const address of [c.from, ...c.to])
    check(clean(address) && address.length <= 254 && email.test(address))
  check(new Set(c.to.map((s) => s.toLowerCase())).size === c.to.length)
  return publicUrl('https://' + c.host).hostname
}

function failure(error) {
  if (/^unsafe-/.test(error.message)) return { error: 'unsafe-address' }
  if (error.message === 'configuration') return { error: 'configuration' }
  if (/TLS|CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(error.code)) return { error: 'certificate' }
  return { error: 'network' }
}

export function signedRequest(c, payload, timestamp) {
  const id = payload.deliveryId
  const body = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      eventId: payload.seq,
      deliveryId: id,
      type: payload.test ? 'test' : payload.type,
      providerId: payload.providerId,
      observedAt: payload.observedAt,
      incidentId: payload.incidentId,
      phase: payload.phase,
      impact: payload.impact,
      freshness: payload.reason,
      scope: payload.scope,
      maintenance: payload.schedule,
      sourceUrl: null,
      summaryCount: payload.summaryCount,
      test: payload.test,
    }),
  )
  const signature = createHmac('sha256', c.signingSecret)
    .update(timestamp + '.' + id + '.')
    .update(body)
    .digest('hex')
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
      'X-StatusRook-Id': id,
      'X-StatusRook-Timestamp': String(timestamp),
      'X-StatusRook-Signature': 'v1=' + signature,
    },
  }
}

function post(url, agent, signal, { body, headers }, kind) {
  return new Promise((accept, reject) => {
    const req = request(url, { method: 'POST', signal, agent, headers, maxHeaderSize: 16384 }, (res) => {
      const status = res.statusCode
      const retry = res.headers['retry-after']
      let retryAfterSeconds =
        retry && /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry) - Date.now()) / 1000
      if (kind === 'discord' && res.headers['x-ratelimit-remaining'] === '0') {
        const reset = Number(res.headers['x-ratelimit-reset-after'])
        if (Number.isFinite(reset)) retryAfterSeconds = Math.max(retryAfterSeconds || 0, reset)
      }
      if (kind === 'slack' || kind === 'discord') {
        const chunks = []
        let size = 0
        res.on('error', reject)
        res.on('aborted', () => reject(new Error('network')))
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > 65536) {
            accept(status >= 300 ? { status, retryAfterSeconds } : { error: 'unconfirmed' })
            res.destroy()
          } else chunks.push(chunk)
        })
        res.on('end', () =>
          accept(confirmation(kind, status, Buffer.concat(chunks).toString(), retryAfterSeconds)),
        )
        return
      }
      res.destroy()
      accept({ status, retryAfterSeconds })
    })
    req.on('error', reject)
    req.end(body)
  })
}

export function transports({ lookup = resolve, httpsDial = dial, smtpConnect = connect, ca } = {}) {
  const send = (kind) => async (c, payload, signal) => {
    const agent = new Agent({ keepAlive: false })
    try {
      const host = validateDestination(kind, c)
      const address = await lookup(host, signal)
      signal.throwIfAborted()
      agent.createConnection = (_, done) => httpsDial(host, address, signal, done)
      if (kind !== 'webhook') {
        const body = Buffer.from(JSON.stringify(chatMessage(kind, payload)))
        const headers = { 'Content-Type': 'application/json', 'Content-Length': body.length }
        return await post(chatUrl(kind, c.url), agent, signal, { body, headers }, kind)
      }
      return await post(
        new URL(c.url),
        agent,
        signal,
        signedRequest(c, payload, Math.floor(Date.now() / 1000)),
      )
    } catch (error) {
      return failure(error)
    } finally {
      agent.destroy()
    }
  }
  return {
    webhook: send('webhook'),
    ...Object.fromEntries(chatKinds.map((kind) => [kind, send(kind)])),
    async smtp(c, payload, signal, previous = {}, checkpoint = async () => {}) {
      const slots = { ...previous }
      try {
        const host = validateDestination('smtp', c)
        const address = await lookup(host, signal)
        const subject = payload.test ? 'StatusRook test' : 'StatusRook ' + payload.type
        const text = [
          subject,
          payload.providerId,
          payload.phase,
          payload.impact,
          payload.reason,
          payload.summaryCount ? 'Events in summary ' + payload.summaryCount : null,
          'Delivery ' + payload.deliveryId,
        ]
          .filter(Boolean)
          .join('\n')
        const html =
          '<pre>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>'
        for (const [i, to] of c.to.entries()) {
          if (['accepted', 'permanent'].includes(slots[i])) continue
          signal.throwIfAborted()
          const mail = createTransport({
            host: address,
            port: c.port,
            secure: c.tls === 'implicit',
            requireTLS: true,
            tls: { servername: host, rejectUnauthorized: true, ca },
            servername: host,
            auth: c.username ? { user: c.username, pass: c.password } : undefined,
            disableFileAccess: true,
            disableUrlAccess: true,
            logger: false,
            debug: false,
            connectionTimeout: 8000,
            greetingTimeout: 8000,
            socketTimeout: 8000,
            getSocket(_, done) {
              if (c.tls === 'implicit') {
                return dial(
                  host,
                  address,
                  signal,
                  (error, socket) => done(error, { connection: socket, secured: true }),
                  (opts) =>
                    tls.connect({
                      ...opts,
                      ca,
                      socket: smtpConnect({ host: address, port: c.port, signal }),
                    }),
                )
              }
              const socket = smtpConnect({ host: address, port: c.port, signal })
              const fail = (err) => done(err)
              socket.once('error', fail)
              socket.once('connect', () => {
                socket.off('error', fail)
                if (socket.remoteAddress !== address) {
                  socket.destroy()
                  return done(new Error('unsafe-peer'))
                }
                done(null, { connection: socket })
              })
            },
          })
          try {
            await mail.sendMail({
              from: c.from,
              to,
              subject,
              text,
              html,
              messageId: '<' + payload.deliveryId + '.' + i + '@statusrook.invalid>',
            })
            slots[i] = 'accepted'
          } catch (error) {
            if (error.responseCode >= 500) slots[i] = 'permanent'
            else if (failure(error).error !== 'network') return { ...failure(error), slots }
            else slots[i] = 'transient'
          } finally {
            mail.close()
          }
          await checkpoint(slots)
        }
        const values = Object.values(slots)
        return {
          protocol: 'smtp',
          slots,
          status: values.includes('transient') ? 450 : values.includes('permanent') ? 550 : 250,
        }
      } catch (error) {
        return { ...failure(error), slots }
      }
    },
  }
}
