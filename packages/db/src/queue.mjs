import { PgBoss } from 'pg-boss'

export const deliveryQueue = 'deliver-intent'

export function runtimeQueue(pool) {
  return new PgBoss({
    db: { executeSql: (query, params) => pool.query(query, params) },
    schema: 'jobs',
    migrate: false,
    schedule: false,
    supervise: false,
    reindex: false,
    persistQueueStats: false,
    persistWarnings: false,
    registerInstance: false,
  })
}
