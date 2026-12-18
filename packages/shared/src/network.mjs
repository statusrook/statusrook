import { Resolver } from 'node:dns/promises'
import { connect } from 'node:tls'
import ipaddr from 'ipaddr.js'
import { isIP } from 'node:net'

export function publicUrl(value) {
  // Require a literal DNS authority, no URL parser repairs or path traversal.
  if (
    !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?]|$)/i.test(value) ||
    /[\\#\s\p{Cc}]|%(?:00|0a|0d|25|2e|2f|5c)|%(?![a-f\d]{2})|\/\.{1,2}(?:[/?]|$)/iu.test(value)
  ) {
    throw new Error('unsafe-url')
  }
  const url = new URL(value)
  const host = url.hostname
  if (
    isIP(host) ||
    host.length > 253 ||
    !host.includes('.') ||
    host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /\.(localhost|local|lan|internal|home|arpa|onion|invalid|test)$/.test(host)
  ) {
    throw new Error('unsafe-host')
  }
  return url
}
export async function resolve(host, signal, resolver = new Resolver()) {
  signal.throwIfAborted()
  const cancel = () => resolver.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const answers = (
      await Promise.all(
        ['resolve4', 'resolve6'].map((method) =>
          resolver[method](host + '.').catch((error) => {
            if (error.code === 'ENODATA') return []
            throw error
          }),
        ),
      )
    ).flat()
    if (
      !answers.length ||
      answers.some((value) => {
        const ip = ipaddr.parse(value)
        return (
          ip.range() !== 'unicast' ||
          value === '168.63.129.16' ||
          (ip.kind() === 'ipv6' && !ip.match(ipaddr.parseCIDR('2000::/3')))
        )
      })
    )
      throw new Error('unsafe-dns')
    return answers[0]
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

// Do not hand a socket to the HTTP writer until TLS and peer checks finish.
export function dial(host, address, signal, done, open = connect) {
  const socket = open({ host: address, port: 443, servername: host, rejectUnauthorized: true, signal })
  const fail = (error) => done(error)
  socket.once('error', fail)
  socket.once('secureConnect', () => {
    socket.off('error', fail)
    if (
      !socket.authorized ||
      !socket.remoteAddress ||
      ipaddr.parse(socket.remoteAddress).toString() !== ipaddr.parse(address).toString()
    ) {
      socket.destroy()
      return done(new Error('unsafe-peer'))
    }
    done(null, socket)
  })
}
