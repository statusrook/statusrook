import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export async function readKeyring(path) {
  if (!path) throw new Error('Set KEYRING_FILE to the mounted keyring')
  return keyring(JSON.parse(await readFile(path, 'utf8')))
}

export function keyring({ active, keys }) {
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('Invalid keyring')
  const entries = new Map()
  for (const [id, encoded] of Object.entries(keys)) {
    const key = typeof encoded === 'string' ? Buffer.from(encoded, 'base64') : Buffer.alloc(0)
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || key.length !== 32 || key.toString('base64') !== encoded) {
      throw new Error('Invalid keyring entry')
    }
    entries.set(id, key)
  }
  if (!entries.has(active)) throw new Error('Active encryption key missing')
  return { active, entries }
}

const aad = (id, keyId, version) => Buffer.from(JSON.stringify(['statusrook-channel', version, id, keyId]))
const algorithm = 'aes-256-gcm'

export function seal(channelId, value, ring) {
  const version = 1
  const nonce = randomBytes(12)
  const cipher = createCipheriv(algorithm, ring.entries.get(ring.active), nonce, { authTagLength: 16 })
  cipher.setAAD(aad(channelId, ring.active, version))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return { keyId: ring.active, nonce, ciphertext: Buffer.concat([Buffer.from([version]), cipher.getAuthTag(), encrypted]) }
}

export function open(channelId, { keyId, nonce, ciphertext }, ring) {
  const version = ciphertext[0]
  const key = ring.entries.get(keyId)
  if (!key || version !== 1 || nonce.length !== 12 || ciphertext.length < 18) {
    throw new Error('Channel secret could not be opened')
  }
  try {
    const decipher = createDecipheriv(algorithm, key, nonce, { authTagLength: 16 })
    decipher.setAAD(aad(channelId, keyId, version))
    decipher.setAuthTag(ciphertext.subarray(1, 17))
    const decoded = Buffer.concat([decipher.update(ciphertext.subarray(17)), decipher.final()])
    return JSON.parse(decoded.toString('utf8'))
  } catch {
    throw new Error('Channel secret could not be opened')
  }
}

// Called inside an app transaction. Lock rows and keep the channel configuration version.
export async function rotateChannels(client, ring) {
  const { rows } = await client.query(`
    SELECT id, key_id AS "keyId", nonce, encrypted_config AS ciphertext
    FROM app.channel WHERE key_id <> $1 ORDER BY id FOR UPDATE
  `, [ring.active])
  for (const row of rows) {
    const wrapped = seal(row.id, open(row.id, row, ring), ring)
    await client.query('UPDATE app.channel SET key_id=$2, nonce=$3, encrypted_config=$4 WHERE id=$1',
      [row.id, wrapped.keyId, wrapped.nonce, wrapped.ciphertext])
  }
  return rows.length
}
