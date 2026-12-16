// Run with only an empty secret directory mounted. Refuse to rotate an existing installation.
import { chownSync, readdirSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
if (readdirSync('/output').length) throw new Error('Production secret directory must be empty')
function save(name, value, uid = 65532) {
  const path = '/output/' + name
  writeFileSync(path, value, { mode: 0o600, flag: 'wx' })
  chownSync(path, uid, uid)
}
for (const role of ['postgres', 'owner', 'app', 'collector']) {
  const password = randomBytes(32).toString('hex')
  save(role + '-password', password, 999)
  if (role !== 'postgres') save(role, 'postgresql://statusrook_' + role + ':' + password + '@postgres/statusrook')
}
save('signing', randomBytes(32).toString('hex'))
save('keyring', JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('base64') } }))
