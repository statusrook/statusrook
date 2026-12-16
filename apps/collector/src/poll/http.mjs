import { dial, resolve, publicUrl } from '@statusrook/shared/network'
export { dial, resolve }
import { Agent, get } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
const limit = 2 * 1024 * 1024

export async function read(response, signal) {
  const { headers, statusCode: status } = response
  const encoding = headers['content-encoding'] ?? 'identity'
  if (status >= 300 && status < 400 && status !== 304) throw new Error('redirect')
  if (status !== 200) return { status, headers }
  if (Number(headers['content-length']) > limit || !['identity', 'gzip'].includes(encoding)) {
    throw new Error('unsafe-body')
  }
  const chunks = []
  let wire = 0
  let size = 0
  await pipeline(
    response,
    async function* (input) {
      for await (const chunk of input) {
        if ((wire += chunk.length) > limit) throw new Error('wire-limit')
        yield chunk
      }
    },
    ...(encoding === 'gzip' ? [createGunzip()] : []),
    async (input) => {
      for await (const chunk of input) {
        if ((size += chunk.length) > limit) throw new Error('decoded-limit')
        chunks.push(chunk)
      }
    },
    { signal },
  )
  if (!response.complete) throw new Error('truncated')
  return { status, headers, body: Buffer.concat(chunks) }
}

export async function request(source, validators, parent) {
  const url = publicUrl(source.endpoint)
  const signal = AbortSignal.any([parent, AbortSignal.timeout(20000)])
  const address = await resolve(url.hostname, signal)
  signal.throwIfAborted()
  const agent = new Agent({ keepAlive: false })
  agent.createConnection = (_, done) => dial(url.hostname, address, signal, done)
  const headers = {
    'User-Agent': 'StatusRook/0.1 (+https://github.com/statusrook/statusrook)',
    'Accept-Encoding': 'gzip',
  }
  if (validators.etag) headers['If-None-Match'] = validators.etag
  if (validators.modified) headers['If-Modified-Since'] = validators.modified.toUTCString()
  try {
    const response = await new Promise((accept, reject) => {
      const req = get(url, { signal, agent, headers, maxHeaderSize: 16384 }, accept)
      req.on('error', reject)
      req.on('upgrade', (_, socket) => {
        socket.destroy()
        reject(new Error('upgrade'))
      })
    })
    try {
      return await read(response, signal)
    } finally {
      response.destroy()
    }
  } finally {
    agent.destroy()
  }
}
