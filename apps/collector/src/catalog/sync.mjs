import { transaction } from '@statusrook/db'
import { hash } from './build.mjs'

export const mapping = (source) => hash([4, source])

// Call only with a complete, validated list, in the lease completion transaction.
export async function dimensions(db, provider, kind, items) {
  await db.query('SELECT id FROM catalog.provider WHERE id=$1 FOR UPDATE', [provider])
  const retired = await db.query(
    `UPDATE catalog.dimension SET retired_at=now()
    WHERE provider_id=$1 AND kind=$2 AND retired_at IS NULL AND NOT (upstream_key=ANY($3))
    RETURNING id`,
    [provider, kind, items.map((item) => item.key)],
  )
  await db.query(
    `INSERT INTO catalog.dimension(provider_id,kind,upstream_key,label)
    SELECT $1,$2,key,label FROM jsonb_to_recordset($3) AS item(key text,label text)
    ON CONFLICT(provider_id,kind,upstream_key) DO UPDATE SET label=excluded.label,retired_at=NULL
    WHERE catalog.dimension.label<>excluded.label OR catalog.dimension.retired_at IS NOT NULL`,
    [provider, kind, JSON.stringify(items)],
  )
  return retired.rows.map(({ id }) => ({ code: 'retired-dimension', id }))
}

export function synchronize(pool, catalog) {
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(84021)')
    const known = await db.query('SELECT id,name,aliases FROM catalog.provider')
    const names = new Map()
    const fold = (name) => name.normalize('NFKC').trim().toLowerCase()
    for (const p of known.rows) {
      for (const name of [p.id, p.name, ...p.aliases]) names.set(fold(name), p.id)
    }
    const active = []
    const skipped = []
    providers: for (const p of catalog.providers) {
      for (const name of [p.id, p.name, ...(p.aliases ?? [])]) {
        const owner = names.get(fold(name))
        if (!owner || owner === p.id) continue
        if (p.id.startsWith('local-')) {
          skipped.push({ code: 'reserved-local-name', id: p.id })
          continue providers
        }
        if (!owner.startsWith('local-')) throw new Error('reserved-provider-name')
      }
      await db.query(
        `INSERT INTO catalog.provider(id,name,category,aliases,homepage,definition_hash,capabilities)
        VALUES($1,$2,$3,$4,$5,decode($6,'hex'),$7)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, category=excluded.category,
          aliases=excluded.aliases, homepage=excluded.homepage, definition_hash=excluded.definition_hash,
          capabilities=excluded.capabilities, retired_at=NULL
        WHERE catalog.provider.definition_hash<>excluded.definition_hash OR catalog.provider.retired_at IS NOT NULL`,
        [p.id, p.name, p.category, p.aliases ?? [], p.homepage, p.digest, JSON.stringify(p.capabilities)],
      )
      for (const s of p.sources) {
        const origin = new URL(s.endpoint).origin
        await db.query(
          `INSERT INTO catalog.source(provider_id,source_key,adapter,origin,interval_s,coverage,mapping_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(provider_id,source_key) DO UPDATE SET
          adapter=excluded.adapter,origin=excluded.origin,interval_s=excluded.interval_s,
          coverage=excluded.coverage,mapping_hash=excluded.mapping_hash,retired_at=NULL
          WHERE catalog.source.mapping_hash IS DISTINCT FROM excluded.mapping_hash OR catalog.source.retired_at IS NOT NULL`,
          [p.id, s.key, s.adapter, origin, s.intervalSeconds, s.coverage, mapping(s)],
        )
        const {
          rows: [row],
        } = await db.query('SELECT id FROM catalog.source WHERE provider_id=$1 AND source_key=$2', [p.id, s.key])
        active.push(row.id)
        await db.query('INSERT INTO ingest.origin(origin,next_allowed) VALUES($1,now()) ON CONFLICT DO NOTHING', [
          origin,
        ])
      }
    }
    await db.query('UPDATE catalog.source SET retired_at=now() WHERE retired_at IS NULL AND NOT (id=ANY($1))', [
      active,
    ])
    await db.query('UPDATE catalog.provider SET retired_at=now() WHERE retired_at IS NULL AND NOT (id=ANY($1))', [
      catalog.providers.map((p) => p.id),
    ])
    const retired = await db.query(`UPDATE catalog.dimension SET retired_at=now()
      WHERE retired_at IS NULL AND provider_id IN (SELECT id FROM catalog.provider WHERE retired_at IS NOT NULL)
      RETURNING id`)
    return skipped.concat(retired.rows.map(({ id }) => ({ code: 'retired-dimension', id })))
  })
}
