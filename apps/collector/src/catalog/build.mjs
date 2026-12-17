import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMap, isScalar, parseDocument, visit } from 'yaml'
import Ajv from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import { publicUrl } from '../poll/url.mjs'

const root = fileURLToPath(new URL('../../../../providers/', import.meta.url))
const schema = JSON.parse(await readFile(join(root, 'schema.json')))
const ajv = new Ajv({ strict: true })
formats(ajv)
const validate = ajv.compile(schema)
export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function definition(bytes, path, local = false) {
  if (bytes.length > 32768) throw new Error('definition-size')
  const text = new TextDecoder('utf8', { fatal: true }).decode(bytes)
  if (path.endsWith('.json')) JSON.parse(text)
  const doc = parseDocument(text, { schema: 'core' })
  if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== '1.2') {
    throw new Error('invalid-yaml')
  }
  visit(doc, {
    Alias() {
      throw new Error('alias')
    },
    Node(_, node, parents) {
      if (node.tag || node.anchor || parents.filter((p) => p.items).length > 12) throw new Error('unsafe-yaml')
      if (isMap(node))
        for (const { key } of node.items) {
          if (
            !isScalar(key) ||
            typeof key.value !== 'string' ||
            ['<<', 'constructor', 'prototype', '__proto__'].includes(key.value)
          )
            throw new Error('unsafe-key')
        }
    },
  })
  const item = doc.toJS({ maxAliasCount: 0 })
  if (!validate(item) || !['.json', '.yaml', '.yml'].some(ext => path === item.category + '/' + item.id + ext) || item.id.startsWith('local-') !== local) {
    throw new Error('invalid-definition')
  }
  publicUrl(item.homepage)
  publicUrl(item.review.termsUrl)
  const keys = new Set()
  for (const source of item.sources) {
    const { intervalSeconds: interval, minimumSeconds, requestsPerHour, staleAfterSeconds } = source
    if (
      keys.has(source.key) ||
      interval < minimumSeconds ||
      interval * requestsPerHour < 3600 ||
      staleAfterSeconds < 2 * interval ||
      staleAfterSeconds > 172800
    )
      throw new Error('invalid-source')
    keys.add(source.key)
    source.endpoint = publicUrl(source.endpoint).href
  }
  return item
}

export async function build(directory = root, approvals) {
  approvals ??= JSON.parse(await readFile(join(directory, 'approved.json')))
  const providers = []
  const names = new Map()
  const endpoints = new Set()
  const files = []
  async function scan(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isSymbolicLink()) throw new Error('symlink')
      if (entry.isDirectory()) await scan(file)
      else if (/\.(?:json|ya?ml)$/i.test(entry.name) && !['schema.json', 'approved.json'].includes(entry.name)) {
        if (!entry.isFile() || (await stat(file)).size > 32768) throw new Error('unsafe-file')
        files.push(file)
      }
    }
  }
  await scan(directory)
  for (const file of files.sort()) {
    const item = definition(await readFile(file), relative(directory, file))
    const digest = hash(item)
    if (!Object.hasOwn(approvals, item.id) || approvals[item.id] !== digest)
      throw new Error('unapproved definition ' + item.id + ' ' + digest)
    const aliases = new Set()
    for (const name of [item.id, item.name, ...(item.aliases ?? [])]) {
      const key = name.normalize('NFKC').trim().toLowerCase()
      if (!key || (names.has(key) && names.get(key) !== item.id)) throw new Error('name-collision')
      names.set(key, item.id)
    }
    for (const alias of item.aliases ?? []) {
      const key = alias.normalize('NFKC').trim().toLowerCase()
      if (aliases.has(key)) throw new Error('alias-collision')
      aliases.add(key)
    }
    for (const source of item.sources) {
      if (endpoints.has(source.endpoint)) throw new Error('endpoint-collision')
      endpoints.add(source.endpoint)
    }
    providers.push({
      ...item,
      digest,
      capabilities: [...new Set(item.sources.flatMap((s) => s.capabilities))].sort(),
    })
  }
  return { schemaVersion: 1, digest: hash(providers), providers }
}

if (import.meta.main) console.log(JSON.stringify(await build()))
