import { connectionStringFromFile, database, transaction } from '@statusrook/db'
import { issueReset, setupToken } from '../auth/accounts.mjs'
import { readKeyring, rotateChannels } from '../notifications/secrets.mjs'

export async function hostCommand(pool, command, argument, environment = process.env) {
  if (command === 'setup-token' && argument === undefined) return setupToken(pool)
  if (command === 'reset-admin' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(argument ?? '')) {
    return issueReset(pool, argument, null, null, { localAdmin: true })
  }
  if (command === 'rotate-keys' && argument === undefined) {
    const ring = await readKeyring(environment.KEYRING_FILE)
    return transaction(pool, (client) => rotateChannels(client, ring))
  }
  throw new Error('Usage: setup-token | reset-admin USER_UUID | rotate-keys')
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  let pool
  try {
    pool = database(await connectionStringFromFile('APP_DB_URL_FILE'))
    console.log(await hostCommand(pool, ...process.argv.slice(2, 4)))
  } catch {
    console.error('Host command failed. Use setup-token, reset-admin USER_UUID or rotate-keys with the required mounted files.')
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}
