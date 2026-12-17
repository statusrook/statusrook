import { transports } from './notifications/transports.mjs'
import { readKeyring } from './notifications/secrets.mjs'
import { startNotifications } from './notifications/dispatch.mjs'
import { watchHealth } from './api/evidence.mjs'
import { readFile } from 'node:fs/promises'
import { connectionStringFromFile, database } from '@statusrook/db'
import { buildServer } from './api/server.mjs'

async function main() {
  const configuredOrigin = new URL(process.env.PUBLIC_URL ?? '')
  const development = process.env.STATUSROOK_LOCAL_DEV === '1'
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(configuredOrigin.hostname)
  if (configuredOrigin.protocol !== 'https:' && !(development && loopback && configuredOrigin.protocol === 'http:') ||
      configuredOrigin.href !== configuredOrigin.origin + '/') throw new Error('PUBLIC_URL must be an allowed origin')
  const secret = (await readFile(process.env.AUTH_SECRET_FILE, 'utf8')).trim()
  if (secret.length < 32) throw new Error('Auth signing secret is too short')
  const pollFloor = Number(process.env.POLL_FLOOR_SECONDS ?? 60)
  if (!Number.isInteger(pollFloor) || pollFloor < 60 || pollFloor > 86400) throw new Error('Invalid poll floor')
  const pool = database(await connectionStringFromFile('APP_DB_URL_FILE'))
  try {
    const ring = process.env.KEYRING_FILE ? await readKeyring(process.env.KEYRING_FILE) : null
    const server = await buildServer(pool, {
      ring,
      origin: configuredOrigin.origin, development: development && loopback, secret, pollFloor,
      oidcFile: process.env.OIDC_CONFIG_FILE,
      pauseDelivery: process.env.DELIVERY_PAUSED === 'true',
    })
    const stopNotifications = await startNotifications(pool, {
      transports: ring ? transports() : {},
      paused: process.env.DELIVERY_PAUSED === 'true', keyringFile: process.env.KEYRING_FILE,
    })
    const stopHealth = watchHealth(pool)
    const close = async () => {
      stopHealth()
      await stopNotifications()
      await server.close()
      await pool.end()
    }
    process.once('SIGTERM', close)
    process.once('SIGINT', close)
    await server.listen({
      host: process.env.BIND_ADDRESS ?? '127.0.0.1',
      port: Number(process.env.APP_PORT ?? 8080),
    })
    console.log('StatusRook app listening')
  } catch (error) {
    await pool.end()
    throw error
  }
}

main().catch(() => {
  console.error('Could not start StatusRook. Check the deployment configuration.')
  process.exitCode = 1
})
