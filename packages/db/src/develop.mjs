import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const command = process.argv.slice(2)
if (command.length < 1) throw new Error('Use develop.mjs up --build, or pass another Docker Compose command')
const directory = resolve(process.env.STATUSROOK_DEV_SECRETS ?? 'secrets/development')
const uid = process.getuid()
const gid = process.getgid()
await mkdir(directory, { recursive: true, mode: 0o700 })

async function material(name, value) {
  const path = resolve(directory, name)
  try {
    await writeFile(path, value, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  return readFile(path, 'utf8')
}

for (const name of ['postgres', 'owner', 'app', 'collector']) {
  const password = await material(name + '-password', randomBytes(24).toString('hex'))
  if (name !== 'postgres') {
    await material(name + '-db-url', `postgresql://statusrook_${name}:${encodeURIComponent(password)}@postgres/statusrook`)
  }
}
await material('auth-secret', randomBytes(32).toString('hex'))
await material('keyring.json', JSON.stringify({
  active: 'development', keys: { development: randomBytes(32).toString('base64') },
}))

const result = spawnSync('docker', ['compose', '--project-name', process.env.STATUSROOK_DEV_PROJECT ?? 'statusrook-dev',
  '--file', 'docker-compose-dev.yml', ...command], {
  stdio: 'inherit',
  env: {
    ...process.env,
    STATUSROOK_DEV_SECRETS: directory,
    STATUSROOK_DEV_UID: String(uid),
    STATUSROOK_DEV_GID: String(gid),
  },
})
process.exitCode = result.status ?? 1
