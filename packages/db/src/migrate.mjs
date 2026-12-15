import { connectionStringFromFile, database, migrate } from './index.mjs'

const pool = database(await connectionStringFromFile('MIGRATION_DB_URL_FILE'))
try {
  const applied = await migrate(pool)
  console.log(`Database ready. Applied ${applied} migration(s).`)
} catch {
  console.error('Migration failed. Check the database owner, schema and release version.')
  process.exitCode = 1
} finally {
  await pool.end()
}
