import { constants } from 'node:fs'
import { access, lstat, open, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { build, definition, hash } from './build.mjs'
import { publicUrl } from '../poll/url.mjs'

async function readonly(path) {
  try {
    await access(path, constants.W_OK)
    return false
  } catch (error) {
    return error.code === 'EROFS' || error.code === 'EACCES'
  }
}

async function load(path, relative, hosts) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768 || !(await readonly(path))) throw Error()
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) throw Error()
    const item = definition(bytes.subarray(0, bytesRead), relative, true)
    if ([item.name, ...(item.aliases ?? [])].some(s => /[<>\p{Cc}]/u.test(s)) || JSON.stringify(item).includes('\\u0000')) throw Error()
    if (!/^local-[a-z][a-z0-9-]*$/.test(item.id)) throw Error()
    for (const source of item.sources) {
      if (!['redis-rss','json','statuspage','rss','atom','gcp','better-stack','instatus','postmark','heroku','zendesk','oci','custom-api'].includes(source.adapter) ||
          source.quotaGroup) throw Error()
    }
    for (const value of [item.homepage, item.review.termsUrl, ...item.sources.map(s => s.endpoint)]) {
      const url = publicUrl(value)
      if (!hosts.has(url.hostname) || url.search) throw Error()
    }
    return { ...item, digest: hash(item), capabilities: [...new Set(item.sources.flatMap(s => s.capabilities))].sort() }
  } finally {
    await file.close()
  }
}

const names = p => [p.id, p.name, ...(p.aliases ?? [])].map(s => s.normalize('NFKC').trim().toLowerCase())
export async function localCatalog(stock, directory, allowlist, warn = console.warn) {
  const hosts = new Set(allowlist.split(',').map(s => s.trim().toLowerCase()))
  const reserved = new Set(stock.providers.flatMap(names))
  const urls = new Set(stock.providers.flatMap(p => p.sources.map(s => s.endpoint)))
  const providers = [...stock.providers]
  const reject = () => warn('local-provider-unavailable')
  try {
    if (!(await lstat(directory)).isDirectory() || !(await readonly(directory))) throw Error()
    let dirs = 0, files = 0
    for await (const category of await opendir(directory)) {
      if (++dirs > 16) throw Error()
      const dir = join(directory, category.name)
      if (!category.isDirectory() || !(await readonly(dir))) { reject(); continue }
      for await (const entry of await opendir(dir)) {
        if (++files > 64) throw Error()
        try {
          if (!entry.isFile() || !/\.(json|ya?ml)$/.test(entry.name)) throw Error()
          const item = await load(join(dir, entry.name), category.name + '/' + entry.name, hosts)
          const keys = names(item)
          const endpoints = item.sources.map(s => s.endpoint)
          if (keys.some(k => !k || reserved.has(k)) || new Set(keys.slice(2)).size !== keys.length - 2 ||
              new Set(endpoints).size !== endpoints.length || endpoints.some(u => urls.has(u))) throw Error()
          keys.forEach(k => reserved.add(k))
          endpoints.forEach(u => urls.add(u))
          providers.push(item)
        } catch { reject() }
      }
    }
  } catch { reject(); return stock }
  providers.sort((a,b) => a.id.localeCompare(b.id))
  return { ...stock, providers, digest: hash(providers) }
}

export async function runtimeCatalog(env = process.env) {
  const stock = await build()
  const optIn = new Set((env.STATUSROOK_HTML_IDS ?? '').split(','))
  stock.providers = stock.providers.filter(p => !p.sources.some(s => s.adapter === 'html') || optIn.has(p.id))
  stock.digest = hash(stock.providers)
  return env.STATUSROOK_LOCAL_HOSTS
    ? localCatalog(stock, '/etc/statusrook/providers', env.STATUSROOK_LOCAL_HOSTS)
    : stock
}
