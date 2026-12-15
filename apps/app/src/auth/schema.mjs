import { boolean, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const identity = pgSchema('auth')
const date = (name) => timestamp(name, { withTimezone: true, mode: 'date' })

export const user = identity.table('user', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull(),
  name: text('name').notNull(),
  image: text('image'),
  createdAt: date('created_at').notNull(),
  updatedAt: date('updated_at').notNull(),
})

export const session = identity.table('session', {
  id: uuid('id').primaryKey(),
  token: text('token').notNull().unique(),
  userId: uuid('user_id').notNull().references(() => user.id),
  expiresAt: date('expires_at').notNull(),
  createdAt: date('created_at').notNull(),
  updatedAt: date('updated_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
})

export const account = identity.table('account', {
  id: uuid('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: uuid('user_id').notNull().references(() => user.id),
  password: text('password'),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: date('access_token_expires_at'),
  refreshTokenExpiresAt: date('refresh_token_expires_at'),
  scope: text('scope'),
  createdAt: date('created_at').notNull(),
  updatedAt: date('updated_at').notNull(),
})

export const verification = identity.table('verification', {
  id: uuid('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: date('expires_at').notNull(),
  createdAt: date('created_at').notNull(),
  updatedAt: date('updated_at').notNull(),
})

// Compare the pinned generator's field contract with the reviewed PostgreSQL schema.
export async function verifyAuthSchema(connection) {
  const { getAuthTables } = await import('better-auth/db')
  const { getTableColumns } = await import('drizzle-orm')
  const tables = { user, session, account, verification }
  const generated = getAuthTables({ rateLimit: { storage: 'memory' } })
  for (const [model, description] of Object.entries(generated)) {
    const adapterColumns = getTableColumns(tables[model])
    const { rows } = await connection.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='auth' AND table_name=$1`, [model])
    const sqlColumns = new Set(rows.map((row) => row.column_name))
    for (const field of ['id', ...Object.keys(description.fields)]) {
      if (!sqlColumns.has(adapterColumns[field]?.name)) throw new Error(`Missing reviewed auth field: ${model}.${field}`)
    }
  }
}
