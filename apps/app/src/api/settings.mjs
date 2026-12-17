import { transaction } from '@statusrook/db'
import { audit, nameInput } from '../auth/accounts.mjs'
import { invalid, Problem } from './problem.mjs'
import { zoneInput } from './zone.mjs'

const fields = `id, name, zone, retention_days AS "retentionDays",
  interval_floor_s AS "intervalFloorSeconds", delivery_paused AS "deliveryPaused", version::integer`

export async function readSettings(connection, config) {
  const { rows: [settings] } = await connection.query(`SELECT ${fields} FROM app.settings`)
  return {
    ...settings,
    intervalFloorSeconds: Math.max(settings.intervalFloorSeconds, config.pollFloor ?? 60),
    deliveryPaused: settings.deliveryPaused || !!config.pauseDelivery,
    locks: { minimumPollFloor: config.pollFloor ?? 60, deliveryPaused: !!config.pauseDelivery },
  }
}
export async function updateSettings(pool, config, changes, actor, requestId, expectedVersion) {
  if (!changes || typeof changes !== 'object' ||
      Object.keys(changes).some((key) => !['name','zone','retentionDays','intervalFloorSeconds','deliveryPaused'].includes(key))) {
    throw invalid()
  }
  const name = nameInput(changes.name)
  const zone = zoneInput(changes.zone)
  const { retentionDays, intervalFloorSeconds, deliveryPaused } = changes
  if (!Number.isInteger(retentionDays) || retentionDays < 30 || retentionDays > 400 ||
      !Number.isInteger(intervalFloorSeconds) || intervalFloorSeconds < (config.pollFloor ?? 60) ||
      intervalFloorSeconds > 86400 || typeof deliveryPaused !== 'boolean' ||
      config.pauseDelivery && !deliveryPaused) throw invalid()
  return transaction(pool, async (client) => {
    const { rows: [prior] } = await client.query(`SELECT ${fields} FROM app.settings FOR UPDATE`)
    if (expectedVersion !== undefined && prior.version !== expectedVersion) {
      throw new Problem(412, 'Settings have changed')
    }
    await client.query(`UPDATE app.settings SET name=$1,zone=$2,retention_days=$3,
       interval_floor_s=$4,delivery_paused=$5,version=version+1,updated_at=now() WHERE singleton`,
    [name,zone,retentionDays,intervalFloorSeconds,deliveryPaused])
    // Record changed field names only. A free-form instance name could contain private data.
    const changed = Object.keys(changes).filter((key) => prior[key] !== changes[key])
    await audit(client, actor, 'settings.update', 'settings', prior.id, { changed }, requestId)
    return readSettings(client, config)
  })
}
