import { parse } from 'parse5'
import { check, lookup } from './common.mjs'

// Single reviewed contract. No URL resolution, resource loader or script engine.
export function htmlStatus(body, headers) {
  check(body.length <= 128 * 1024 && /^text\/html(?:;\s*charset=utf-8)?$/i.test(headers['content-type']))
  const document = parse(new TextDecoder('utf8', { fatal: true }).decode(body), { scriptingEnabled: false })
  let count = 0
  let impact
  function visit(node, depth) {
    check(++count <= 4096 && depth <= 32)
    if (node.tagName && (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
        ['script','style','template','noscript','iframe','object'].includes(node.tagName))) return
    if (node.tagName === 'output' && node.attrs.some(a => a.name === 'id' && a.value === 'service-status')) {
      check(!impact && node.childNodes.length === 1 && node.childNodes[0].nodeName === '#text')
      impact = lookup({ Operational: 'operational', Degraded: 'degraded', Outage: 'major' },
        node.childNodes[0].value.trim())
    }
    for (const child of node.childNodes ?? []) visit(child, depth + 1)
  }
  visit(document, 0)
  check(impact)
  return { coverage: 'snapshot', count: 1, impact }
}
