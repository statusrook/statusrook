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
