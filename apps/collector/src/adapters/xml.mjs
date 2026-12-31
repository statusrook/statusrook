import { SaxesParser } from 'saxes'
import { check, digest, record } from './common.mjs'

const atomNamespace = 'http://www.w3.org/2005/Atom'
export function feed(format) {
  const atom = format === 'atom'
  const redis = format === 'redis-rss'
  const cloud = format === 'aws' || format === 'azure'
  return (body, headers, source, now = new Date()) => {
    check(/^(application\/(rss\+xml|atom\+xml|xml)|text\/xml)(;|$)/i.test(headers['content-type']))
    if (cloud) check(!/^application\/atom/i.test(headers['content-type']))
    const input = new TextDecoder('utf8', { fatal: true }).decode(body)
    check(!/<!DOCTYPE|<!ENTITY/i.test(input))
    const parser = new SaxesParser({ xmlns: true })
    const stack = []
    const incidents = []
    let entries = 0, deferredCount = 0, deferredUntil = null
    const depth = atom ? 2 : 3
    let entry,
      start,
      channel = false
    parser.on('doctype', () => check(false))
    parser.on('opentag', (node) => {
      stack.push(node)
      check(stack.length <= 24)
      const native = node.uri === (atom ? atomNamespace : '')
      if (stack.length === 1) check(native && node.local === (atom ? 'feed' : 'rss'))
      if (!atom && stack.length === 2 && node.local === 'channel') {
        check(native && !channel)
        channel = true
      }
      // A misplaced item must not turn a format change into a successful empty poll.
      if ((node.local === 'entry' || node.local === 'item') &&
          (node.uri === '' || node.uri === atomNamespace || stack.length === depth || cloud)) {
        check(native && node.local === (atom ? 'entry' : 'item') && stack.length === depth)
        check((atom || stack[1].local === 'channel') && ++entries <= (redis ? 5000 : 2000))
        start = input.lastIndexOf('<', parser.position - 1)
        entry = new Map()
      }
      if (entry && stack.length === depth + 1 && native) {
        check(!entry.has(node.local) || !['id', 'guid', 'updated', 'pubDate'].includes(node.local))
        entry.set(node.local, '')
      }
    })
    function text(value) {
      if (!entry || stack.length <= depth) return
      const element = stack[depth]
      if (element.uri !== (atom ? atomNamespace : '')) return
      const key = element.local
      if (entry.has(key)) entry.set(key, entry.get(key) + value)
    }
    parser.on('text', text)
    parser.on('cdata', text)
    parser.on('closetag', () => {
      if (entry && stack.length === depth) {
        check(Buffer.byteLength(input.slice(start, parser.position)) <= 65536)
        if (cloud) check(entry.get('title')?.trim())
        const identity = (entry.get(atom ? 'id' : 'guid') || (redis ? entry.get('link') : null))?.trim()
        check(identity && identity.length <= 2048)
        const rawDate = entry.get(atom ? 'updated' : 'pubDate')?.trim()
        // Zen Internet emits the RSS military zone Z (UTC) as a separate token.
        const date = format === 'rss' ? rawDate?.replace(/ Z$/, ' +0000') : rawDate
        check(date && (atom || /(?:GMT|UTC|[+-]\d{4})$/i.test(date)))
        const reported = atom ? date : new Date(date).toISOString()
        const change = digest(['title', 'description', 'summary', 'content'].map((k) => entry.get(k)?.trim()))
        const incident = record({ key: digest(identity), phase: 'open', reported, change })
        // RSS pubDate may be in the future. Do not publish the item prematurely.
        // Cloud formats and Atom retain their existing timestamp validation.
        if (!atom && !cloud && Date.parse(incident.reportedAt) > +now) {
          deferredCount++
          deferredUntil = deferredUntil && deferredUntil < incident.reportedAt ? deferredUntil : incident.reportedAt
        } else incidents.push(incident)
        entry = null
      }
      stack.pop()
    })
    parser.write(input).close()
    check(atom || channel)
    const deferred = deferredCount ? { deferredCount, deferredUntil } : {}
    if (redis) {
      incidents.sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))
      const seen = new Set()
      const latest = incidents.filter(i => !seen.has(i.key) && seen.add(i.key)).slice(0, 2000)
      return { coverage: 'events', count: latest.length, incidents: latest, ...deferred }
    }
    return { coverage: 'events', count: incidents.length, incidents, ...deferred }
  }
}
