import { createHmac } from 'node:crypto'
import { transaction } from '@statusrook/db'
import { audit, nameInput } from '../auth/accounts.mjs'
import { invalid, Problem } from './problem.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const monitorSql = `SELECT m.id,m.version::int,m.name,m.provider_id AS "providerId",m.enabled,
 m.include_unspecified AS "includeUnspecified",m.interval_s AS "intervalSeconds",
 ARRAY(SELECT dimension_id FROM watch.selection w JOIN catalog.dimension d ON d.id=w.dimension_id
   WHERE monitor_id=m.id AND kind='component' ORDER BY dimension_id) components,
 ARRAY(SELECT dimension_id FROM watch.selection w JOIN catalog.dimension d ON d.id=w.dimension_id
   WHERE monitor_id=m.id AND kind='region' ORDER BY dimension_id) regions
 FROM watch.monitor m WHERE m.retired_at IS NULL`

export async function monitors(db, id = null, limit = null, offset = 0) {
  if (id !== null && !uuid.test(id)) throw invalid()
  const { rows } = await db.query(
    monitorSql + ' AND ($1::uuid IS NULL OR m.id=$1) ORDER BY m.updated_at DESC,m.id DESC LIMIT $2 OFFSET $3',
    [id, limit, offset],
  )
  for (const m of rows) if (m.intervalSeconds === null) delete m.intervalSeconds
  if (id && !rows.length) throw new Problem(404, 'Monitor unavailable')
  return rows
}

async function providers(db, filters, minimum, id = null, limit = null, offset = 0) {
  const { q = '', category = '', monitored = '', capability = '', region = '' } = filters
  if (!['', 'true', 'false'].includes(monitored)) throw invalid()
  const { rows } = await db.query(
    `SELECT p.id,p.name,p.aliases,p.category,p.homepage,p.capabilities,
  p.retired_at IS NOT NULL OR s.cadence IS NULL AS retired,
  greatest(s.cadence,$7::int) AS "intervalSeconds",
  CASE WHEN s.events THEN ARRAY['Event feeds cannot establish an all-clear.'] ELSE ARRAY[]::text[] END ||
  CASE WHEN s.aws THEN ARRAY['AWS public events may be incomplete or change format. Account impact is unknown.'] ELSE ARRAY[]::text[] END ||
  CASE WHEN s.azure THEN ARRAY['Azure public RSS covers broad events. Subscription, tenant and regional impact are unknown.'] ELSE ARRAY[]::text[] END ||
  CASE WHEN s.tracker THEN ARRAY['Public tracker issues cover reported incidents only. Closure alone cannot confirm recovery.'] ELSE ARRAY[]::text[] END ||
  CASE WHEN s.better THEN ARRAY['Better Stack public snapshots may be cached. Only current component status is mapped. Regions, incident history and maintenance schedules are unavailable.'] ELSE ARRAY[]::text[] END ||
  CASE WHEN s.mapped THEN ARRAY['Mapped JSON provides current component status only. Unrecognized states are unknown.'] ELSE ARRAY[]::text[] END AS limitations,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',label,'kind',kind,'retired',retired_at IS NOT NULL)
    ORDER BY label,id) FROM catalog.dimension WHERE provider_id=p.id),'[]') dimensions,
  coalesce((SELECT jsonb_agg(jsonb_build_array(component_id,region_id)) FROM catalog.scope
    WHERE provider_id=p.id AND component_id IS NOT NULL AND region_id IS NOT NULL),'[]') pairs
 FROM catalog.provider p CROSS JOIN LATERAL (
   SELECT min(interval_s) cadence,bool_or(coverage='events') events,
     bool_or(adapter='better-stack') better, bool_or(adapter='json') mapped,
     bool_or(adapter='aws') aws, bool_or(adapter='azure') azure, bool_or(adapter='custom-api') tracker FROM catalog.source
   WHERE provider_id=p.id AND retired_at IS NULL
 ) s
 WHERE ($1::text IS NULL OR p.id=$1)
 AND EXISTS(SELECT FROM unnest(p.aliases||ARRAY[p.name,p.id]) term WHERE strpos(lower(term),lower($2))>0)
 AND ($3='' OR lower(p.category)=lower($3))
 AND ($4='' OR EXISTS(SELECT FROM jsonb_array_elements_text(p.capabilities) c WHERE lower(c)=lower($4)))
 AND ($5='' OR EXISTS(SELECT FROM catalog.dimension d WHERE d.provider_id=p.id AND kind='region'
    AND retired_at IS NULL AND lower($5) IN (lower(d.label),lower(d.upstream_key),d.id::text)))
 AND ($6='' OR ($6='true')=EXISTS(SELECT FROM watch.monitor m WHERE m.provider_id=p.id AND m.enabled))
 ORDER BY lower(p.name),p.id LIMIT $8 OFFSET $9`,
    [id, q, category, capability, region, monitored, minimum, limit, offset],
  )
  if (id && !rows.length) throw new Problem(404, 'Provider unavailable')
  return rows
}

const digest = (secret, value) => createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex')
export async function page(request, actor, secret, load, keys = []) {
  const { limit = '25', cursor, ...filters } = request.query
  if (
    Object.entries(request.query).some(
      ([k, v]) => !['cursor', 'limit', ...keys].includes(k) || typeof v !== 'string' || v.length > 100,
    ) ||
    !/^(?:[1-9]\d?|100)$/.test(limit)
  )
    throw invalid()
  const sign = (value) => digest(secret, [actor.id, request.routeOptions.url, request.params, filters, limit, value])
  let offset = 0
  if (cursor !== undefined) {
    const [value, mac, ...extra] = cursor.split('.')
    if (extra.length || mac !== sign(value)) throw invalid()
    const [index, expires] = value.split('-')
    if (Number(expires) < Date.now()) throw new Problem(410, 'Cursor expired')
    offset = Number(index)
  }
  const rows = await load(filters, Number(limit) + 1, offset)
  const next = offset + Number(limit)
  const value = next + '-' + (Date.now() + 900000)
  return {
    items: rows.slice(0, Number(limit)),
    nextCursor: Number(limit) < rows.length ? value + '.' + sign(value) : null,
  }
}

function validate(body) {
  const allowed = [
    'name',
    'providerId',
    'enabled',
    'components',
    'regions',
    'includeUnspecified',
    'intervalSeconds',
  ]
  if (
    !body ||
    Object.keys(body).some((k) => !allowed.includes(k)) ||
    typeof body.providerId !== 'string' ||
    typeof body.enabled !== 'boolean' ||
    typeof body.includeUnspecified !== 'boolean' ||
    (body.intervalSeconds !== undefined &&
      (!Number.isInteger(body.intervalSeconds) || body.intervalSeconds < 60 || body.intervalSeconds > 86400))
  )
    throw invalid()
  for (const values of [body.components, body.regions]) {
    if (
      !Array.isArray(values) ||
      values.length > 500 ||
      new Set(values).size !== values.length ||
      values.some((v) => typeof v !== 'string' || !uuid.test(v))
    )
      throw invalid()
  }
  return { ...body, name: nameInput(body.name) }
}

async function save(pool, request, actor, config) {
  const id = request.params.id
  const remove = request.method === 'DELETE'
  const match = request.headers['if-match']
  if (id !== undefined && !match) throw new Problem(428, 'Supply the monitor version')
  return transaction(pool, async (db) => {
    // Serialize edits with catalog retirement, claims and lease completion.
    await db.query('SELECT pg_advisory_xact_lock(84021)')
    const prior = id ? (await monitors(db, id))[0] : null
    if (prior && match !== '"' + prior.version + '"')
      throw new Problem(412, 'Monitor changed. Reload before saving.')
    const data = remove ? { ...prior, enabled: false } : validate(request.body)
    if (prior && data.providerId !== prior.providerId) throw invalid()
    const route = '/api/v1/monitors'
    let key, bodyHash
    if (!prior) {
      const raw = request.headers['idempotency-key']
      if (typeof raw !== 'string' || !/^[\w-]{8,128}$/.test(raw)) throw invalid()
      key = Buffer.from(digest(config.secret, raw), 'hex')
      bodyHash = Buffer.from(digest(config.secret, data), 'hex')
      const {
        rows: [existing],
      } = await db.query(
        `SELECT resource_id,body_hmac FROM app.idempotency
      WHERE actor_id=$1 AND route=$2 AND key_digest=$3 AND expires_at>now()`,
        [actor.id, route, key],
      )
      if (existing) {
        if (!existing.body_hmac.equals(bodyHash)) throw new Problem(409, 'Creation key already used')
        return (await monitors(db, existing.resource_id))[0]
      }
    }
    const { name, providerId, components, regions, enabled, includeUnspecified, intervalSeconds } = data
    if (!remove) {
      const [p] = await providers(db, {}, config.pollFloor ?? 60, providerId)
      if (p.retired && (enabled || !prior)) throw new Problem(409, 'Provider is unavailable')
      const ids = new Map(p.dimensions.map((d) => [d.id, d]))
      for (const [kind, values] of [
        ['component', components],
        ['region', regions],
      ]) {
        if (values.some((v) => ids.get(v)?.kind !== kind || (ids.get(v).retired && (enabled || !prior))))
          throw new Problem(422, 'Choose active dimensions from this provider')
      }
      const pairs = new Set(p.pairs.map((pair) => pair.join('/')))
      if (components.some((c) => regions.some((r) => !pairs.has(c + '/' + r))))
        throw new Problem(400, 'Unsupported component and region pair')
    }
    const args = [name, providerId, enabled, includeUnspecified, intervalSeconds ?? null]
    const {
      rows: [row],
    } = prior
      ? await db.query(
          `UPDATE watch.monitor SET name=$1,enabled=$3,include_unspecified=$4,interval_s=$5,
    updated_at=clock_timestamp(),version=version+1,retired_at=CASE WHEN $7 THEN clock_timestamp() END
    WHERE id=$6 AND provider_id=$2 RETURNING id,updated_at,version`,
          [...args, id, remove],
        )
      : await db.query(
          `INSERT INTO watch.monitor(name,provider_id,enabled,include_unspecified,interval_s,updated_at)
    VALUES($1,$2,$3,$4,$5,clock_timestamp()) RETURNING id,updated_at,version`,
          args,
        )
    if (prior) {
      await db.query(
        'UPDATE watch.period SET end_at=m.updated_at FROM watch.monitor m WHERE m.id=$1 AND monitor_id=m.id AND end_at IS NULL',
        [id],
      )
      await db.query('DELETE FROM watch.selection WHERE monitor_id=$1', [id])
    } else {
      await db.query(
        `INSERT INTO app.idempotency(actor_id,route,key_digest,body_hmac,resource_id,status,expires_at)
      VALUES($1,$2,$3,$4,$5,201,now()+interval '24 hours')
      ON CONFLICT(actor_id,route,key_digest) DO UPDATE SET body_hmac=$4,resource_id=$5,expires_at=excluded.expires_at`,
        [actor.id, route, key, bodyHash, row.id],
      )
    }
    if (!remove)
      await db.query('INSERT INTO watch.selection SELECT $1,$2,unnest($3::uuid[])', [
        row.id,
        providerId,
        [...components, ...regions],
      ])
    if (enabled)
      await db.query(
        `INSERT INTO watch.period(monitor_id,start_at,revision,frozen_selection)
    SELECT id,updated_at,version,$2 FROM watch.monitor WHERE id=$1`,
        [row.id, { components, regions, includeUnspecified }],
      )
    await audit(
      db,
      actor.id,
      remove ? 'monitor.retire' : prior ? 'monitor.update' : 'monitor.create',
      'monitor',
      row.id,
      { providerId, enabled },
      request.id,
    )
    if (!remove) return (await monitors(db, row.id))[0]
  })
}

export function catalogRoutes(server, pool, guarded, config) {
  const floor = config.pollFloor ?? 60
  server.get(
    '/api/v1/providers',
    guarded('read', (req, _, actor) =>
      page(
        req,
        actor,
        config.secret,
        (filters, limit, offset) => providers(pool, filters, floor, null, limit, offset),
        ['q', 'category', 'capability', 'region', 'monitored'],
      ),
    ),
  )
  server.get(
    '/api/v1/providers/:id',
    guarded('read', async (req) => (await providers(pool, {}, floor, req.params.id))[0]),
  )
  server.get(
    '/api/v1/monitors',
    guarded('read', (req, _, actor) =>
      page(req, actor, config.secret, (_, limit, offset) => monitors(pool, null, limit, offset)),
    ),
  )
  server.get(
    '/api/v1/monitors/:id',
    guarded('read', async (req, reply) => {
      const [item] = await monitors(pool, req.params.id)
      return reply.header('etag', '"' + item.version + '"').send(item)
    }),
  )
  for (const method of ['POST', 'PUT', 'DELETE']) {
    server.route({
      method,
      url: '/api/v1/monitors' + (method === 'POST' ? '' : '/:id'),
      handler: guarded(
        'operate',
        async (req, reply, actor) => {
          const item = await save(pool, req, actor, config)
          if (method === 'DELETE') return reply.code(204).send()
          if (method === 'POST') reply.code(201).header('location', '/api/v1/monitors/' + item.id)
          return reply.header('etag', '"' + item.version + '"').send(item)
        },
        { write: true },
      ),
    })
  }
}
