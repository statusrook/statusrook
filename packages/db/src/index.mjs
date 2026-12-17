import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

const migrationDirectory = new URL('./migrations/', import.meta.url)
const lockId = '6258908511741350801'

export function database(connectionString) {
  if (process.env.STATUSROOK_EXTERNAL_DB === '1') {
    const url = new URL(connectionString)
    if (url.protocol !== 'postgresql:' || !url.hostname || !url.username || !url.password ||
        url.search !== '?sslmode=verify-full&sslrootcert=/run/secrets/db_ca' || url.hash) {
      throw new Error('External PostgreSQL requires the verified TLS connection format')
    }
  }
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 45_000,
  })
  // pg removes a failed idle connection. Let the next checkout reconnect.
  pool.on('error', () => console.warn('Idle PostgreSQL connection lost'))
  return pool
}

export async function connectionStringFromFile(variable) {
  const path = process.env[variable]
  if (!path) throw new Error(`Set ${variable} to a mounted database URL file`)
  return (await readFile(path, 'utf8')).trim()
}

async function migrations() {
  const files = (await readdir(migrationDirectory)).filter((name) => name.endsWith('.sql')).sort()
  return Promise.all(files.map(async (name, position) => {
    const version = position + 1
    if (!name.startsWith(`${String(version).padStart(3, '0')}-`)) {
      throw new Error('Migration versions must be contiguous')
    }
    const sql = await readFile(new URL(name, migrationDirectory), 'utf8')
    return { version, name, sql, checksum: createHash('sha256').update(sql).digest('hex') }
  }))
}

export async function transaction(pool, work) {
  const client = await pool.connect()
  let releaseError
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      releaseError = rollbackError
    }
    throw error
  } finally {
    client.release(releaseError)
  }
}

function matches(row, expected) {
  return expected?.version === row.version && expected.name === row.name &&
    expected.checksum === row.checksum
}

export async function migrate(pool, { target, beforeMigration } = {}) {
  const expected = await migrations()
  const desired = target ?? expected.length
  if (!Number.isInteger(desired) || desired < 1 || desired > expected.length) {
    throw new RangeError('Unknown migration target')
  }
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockId])
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS statusrook_meta;
      CREATE TABLE IF NOT EXISTS statusrook_meta.migration (
        version integer PRIMARY KEY,
        name text NOT NULL,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      GRANT USAGE ON SCHEMA statusrook_meta TO statusrook_app, statusrook_collector;
      GRANT SELECT ON statusrook_meta.migration TO statusrook_app, statusrook_collector;
    `)
    const { rows } = await client.query(
      'SELECT version, name, checksum FROM statusrook_meta.migration ORDER BY version',
    )
    if (rows.length > desired || !rows.every((row, index) => matches(row, expected[index]))) {
      throw new Error('Installed migrations do not match this build')
    }
    for (const migration of expected.slice(rows.length, desired)) {
      await beforeMigration?.(migration.version)
      await client.query(migration.sql)
      await client.query(
        'INSERT INTO statusrook_meta.migration (version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, migration.checksum],
      )
    }
    return desired - rows.length
  })
}

let expectedMigrations
export async function ready(pool) {
  expectedMigrations ??= migrations()
  const expected = await expectedMigrations
  try {
    const { rows } = await pool.query(
      'SELECT version, name, checksum FROM statusrook_meta.migration ORDER BY version',
    )
    return rows.length === expected.length && rows.every((row, index) => matches(row, expected[index]))
  } catch {
    return false
  }
}

export { runtimeQueue, deliveryQueue } from './queue.mjs'
