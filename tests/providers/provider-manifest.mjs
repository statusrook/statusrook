// Provider JSON files are authoritative. Refresh hashes after intentional edits.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { definition, hash } from '../../apps/collector/src/catalog/build.mjs'
const root = new URL('../../providers/', import.meta.url)
const [mode = '--check', ...extra] = process.argv.slice(2)
if (!['--check', '--write'].includes(mode) || extra.length) throw Error('Expected --check or --write')
const entries = []
for (const directory of await readdir(root, { withFileTypes: true })) {
  if (!directory.isDirectory()) continue
  for (const name of await readdir(new URL(directory.name + '/', root))) {
    if (!name.endsWith('.json')) continue
    const path = directory.name + '/' + name
    const item = definition(await readFile(new URL(path, root)), path)
    entries.push([item.id, hash(item)])
  }
}
entries.sort(([a], [b]) => a.localeCompare(b))
if (new Set(entries.map(([id]) => id)).size !== entries.length) throw Error('Duplicate provider ID')
const content = JSON.stringify(Object.fromEntries(entries), null, 2) + '\n'
const target = new URL('approved.json', root)
if (mode === '--write') await writeFile(target, content)
else if (await readFile(target, 'utf8') !== content) throw Error('Provider manifest differs. Review JSON changes and refresh with --write.')
console.log('Validated ' + entries.length + ' provider configurations')
