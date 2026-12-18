import { chatKinds } from '../notifications/chat.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { transaction } from '@statusrook/db'
import { resolve } from '@statusrook/shared/network'
import { audit, nameInput } from '../auth/accounts.mjs'
import { throttle } from '../auth/session.mjs'
import { seal } from '../notifications/secrets.mjs'
import { preview } from '../notifications/evaluate.mjs'
import { validateDestination } from '../notifications/transports.mjs'
import { page } from './catalog.mjs'
import { invalid, Problem } from './problem.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const channels = `SELECT id,version::int,kind,label,enabled,encrypted_config IS NOT NULL AS configured
 FROM app.channel WHERE disabled_at IS NULL`
const rules = `SELECT logical_rule_id AS id,version::int,name,enabled,severity_floor AS "severityFloor",kinds,transitions,
 ARRAY(SELECT monitor_id FROM app.rule_monitor WHERE rule_id=r.id ORDER BY monitor_id) AS "monitorIds",
 ARRAY(SELECT channel_id FROM app.rule_channel WHERE rule_id=r.id ORDER BY channel_id) AS "channelIds"
 FROM app.rule r WHERE disabled_at_seq IS NULL`
const deliveries = `SELECT id,channel_id AS "channelId",event_seq::text AS "eventSeq",test,created_at AS "createdAt",
 CASE WHEN state='pending' AND attempt_count>0 THEN 'retry' ELSE state END AS state,
 attempt_count AS "attemptCount",CASE WHEN state='pending' THEN next_at END AS "nextAt",last_code AS "lastCode"
 FROM app.delivery WHERE true`
const queries = { channels, rules, deliveries }
const kinds = ['incident', 'maintenance', 'health']
const transitions = [
  'opened',
  'escalated',
  'deescalated',
  'updated',
  'resolved',
  'reopened',
  'scheduled',
  'postponed',
  'started',
  'completed',
  'cancelled',
  'stale',
  'unavailable',
  'restored',
]
const level = ['unknown', 'operational', 'degraded', 'partial', 'major']
function check(condition) {
  if (!condition) throw invalid()
}
function shape(value, keys) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => keys.includes(key)),
  )
}
function id(value) {
  check(typeof value === 'string' && uuid.test(value))
  return value
}
async function one(db, resource, key) {
  const column = resource === 'rules' ? 'logical_rule_id' : 'id'
  const {
    rows: [row],
  } = await db.query(queries[resource] + ' AND ' + column + '=$1', [id(key)])
  if (!row) throw new Problem(404, 'Resource unavailable')
  return row
}
async function list(db, resource, f, limit, offset) {
  if (resource !== 'deliveries')
    return (await db.query(queries[resource] + ' ORDER BY id LIMIT $1 OFFSET $2', [limit, offset])).rows
  const { channelId, eventSeq, state, from, to } = f
  if (channelId !== undefined) id(channelId)
  if (eventSeq !== undefined) check(/^\d{1,19}$/.test(eventSeq) && BigInt(eventSeq) <= 9223372036854775807n)
  for (const date of [from, to])
    if (date !== undefined) check(Number.isFinite(Date.parse(date)) && /T.*(Z|[+-]\d\d:\d\d)$/.test(date))
  if (from && to) check(Date.parse(from) < Date.parse(to))
  if (state !== undefined) check(['pending', 'retry', 'leased', 'accepted', 'dead', 'suppressed'].includes(state))
  return (
    await db.query(
      `SELECT * FROM (${deliveries} AND ($1::uuid IS NULL OR channel_id=$1)
   AND ($2::bigint IS NULL OR event_seq=$2) AND ($3::timestamptz IS NULL OR created_at>=$3)
   AND ($4::timestamptz IS NULL OR created_at<$4)) d WHERE ($5::text IS NULL OR state=$5)
   ORDER BY "createdAt" DESC,id LIMIT $6 OFFSET $7`,
      [channelId, eventSeq, from, to, state, limit, offset],
    )
  ).rows
}
async function ruleInput(db, b) {
  shape(b, ['name', 'enabled', 'severityFloor', 'monitorIds', 'channelIds', 'kinds', 'transitions'])
  check(typeof b.enabled === 'boolean' && level.includes(b.severityFloor))
  for (const [name, allowed] of [['kinds', kinds], ['transitions', transitions], ['monitorIds'], ['channelIds']]) {
    const values = b[name]
    check(
      Array.isArray(values) && values.length > 0 && values.length <= 32 && new Set(values).size === values.length,
    )
    for (const item of values) check(allowed ? allowed.includes(item) : id(item))
  }
  const result = await db.query(
    `SELECT (SELECT count(*) FROM watch.monitor WHERE id=ANY($1) AND retired_at IS NULL) AS m,
   (SELECT count(*) FROM app.channel WHERE id=ANY($2) AND disabled_at IS NULL) AS c`,
    [b.monitorIds, b.channelIds],
  )
  check(+result.rows[0].m === b.monitorIds.length && +result.rows[0].c === b.channelIds.length)
  return { ...b, name: nameInput(b.name) }
}
async function saveRule(db, key, prior, b, remove) {
  const {
    rows: [{ seq }],
  } = await db.query('SELECT last_event+1 AS seq FROM facts.counter')
  if (prior)
    await db.query(
      'UPDATE app.rule SET disabled_at_seq=$2,enabled=false WHERE logical_rule_id=$1 AND disabled_at_seq IS NULL',
      [key, seq],
    )
  if (remove) return
  const body = await ruleInput(db, b)
  const {
    rows: [row],
  } = await db.query(
    `INSERT INTO app.rule(logical_rule_id,version,name,enabled,severity_floor,kinds,transitions,active_from_seq)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      key,
      (prior?.version ?? 0) + 1,
      body.name,
      body.enabled,
      body.severityFloor,
      body.kinds,
      body.transitions,
      seq,
    ],
  )
  await db.query('INSERT INTO app.rule_monitor SELECT $1,unnest($2::uuid[])', [row.id, body.monitorIds])
  await db.query('INSERT INTO app.rule_channel SELECT $1,unnest($2::uuid[])', [row.id, body.channelIds])
}
async function saveChannel(db, key, prior, b, remove, config) {
  if (remove) {
    await db.query(
      'UPDATE app.channel SET enabled=false,disabled_at=now(),version=version+1,encrypted_config=NULL,nonce=NULL,key_id=NULL WHERE id=$1',
      [key],
    )
    return
  }
  shape(b, ['kind', 'label', 'enabled', 'secretConfig'])
  check(
    typeof b.enabled === 'boolean' && ['smtp', 'webhook', ...chatKinds].includes(b.kind) && (!prior || b.kind === prior.kind),
  )
  if (!config.ring) throw new Problem(503, 'Destination keyring unavailable')
  const label = nameInput(b.label)
  let secret
  if (!prior || b.secretConfig !== undefined) {
    try {
      const host = validateDestination(b.kind, b.secretConfig)
      await (config.lookup ?? resolve)(host, AbortSignal.timeout(5000))
    } catch {
      throw new Problem(422, 'Check destination settings and public DNS')
    }
    secret = seal(key, b.secretConfig, config.ring)
  }
  if (!secret) {
    await db.query('UPDATE app.channel SET label=$2,enabled=$3,version=version+1 WHERE id=$1', [
      key,
      label,
      b.enabled,
    ])
    return
  }
  await db.query(
    `INSERT INTO app.channel(id,kind,label,enabled,encrypted_config,nonce,key_id)
 VALUES($1,$2,$3,$4,$5,$6,$7)
 ON CONFLICT(id) DO UPDATE SET label=$3,enabled=$4,version=app.channel.version+1,
   encrypted_config=coalesce($5,app.channel.encrypted_config),nonce=coalesce($6,app.channel.nonce),key_id=coalesce($7,app.channel.key_id)`,
    [key, b.kind, label, b.enabled, secret?.ciphertext, secret?.nonce, secret?.keyId],
  )
}
export function notificationRoutes(server, pool, guarded, config) {
  const budget = throttle({ limit: 5, windowMs: 60000 })
  const hash = (value) => createHmac('sha256', config.secret).update(JSON.stringify(value)).digest()
  async function write(req, reply, actor, resource, op) {
    const key = req.params.id ? id(req.params.id) : randomUUID()
    const create = req.method === 'POST'
    const route = req.routeOptions.url.replace(':id', req.params.id ?? '')
    const status = create ? (op ? 202 : 201) : 200
    const result = await transaction(pool, async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(84044)')
      let digest, body
      if (create) {
        const token = req.headers['idempotency-key']
        check(typeof token === 'string' && /^[\w-]{8,128}$/.test(token))
        digest = hash(token)
        body = hash(req.body ?? {})
        const {
          rows: [previous],
        } = await db.query(
          `SELECT resource_id,body_hmac FROM app.idempotency
         WHERE actor_id=$1 AND route=$2 AND key_digest=$3 AND expires_at>now()`,
          [actor.id, route, digest],
        )
        if (previous) {
          if (!previous.body_hmac.equals(body)) throw new Problem(409, 'Request key already used')
          return one(db, resource, previous.resource_id)
        }
      }
      let target = key
      if (op) {
        shape(req.body ?? {}, [])
        target = randomUUID()
        if (op === 'test') {
          budget('instance')
          const channel = await one(db, 'channels', key)
          if (!channel.enabled) throw new Problem(409, 'Enable the destination before testing')
          await db.query(
            `INSERT INTO app.delivery(id,channel_id,channel_version,test,dedup_key)
           VALUES($1,$2,$3,true,$4)`,
            [target, key, channel.version, 'test/' + target],
          )
        } else {
          const replay = await db.query(
            `INSERT INTO app.delivery(id,event_seq,channel_id,channel_version,matched_rule_ids,matched_monitor_ids,replay_of,dedup_key)
           SELECT $1,d.event_seq,d.channel_id,d.channel_version,d.matched_rule_ids,d.matched_monitor_ids,d.id,$3
           FROM app.delivery d JOIN app.channel c ON c.id=d.channel_id
           WHERE d.id=$2 AND d.state IN ('dead','accepted') AND NOT d.test AND c.enabled AND c.version=d.channel_version`,
            [target, key, 'replay/' + target],
          )
          if (!replay.rowCount) throw new Problem(409, 'Delivery is not eligible for replay')
        }
      } else {
        const prior = create ? null : await one(db, resource, key)
        if (prior) {
          if (!req.headers['if-match']) throw new Problem(428, 'Supply the current version')
          if (req.headers['if-match'] !== '"' + prior.version + '"')
            throw new Problem(412, 'Resource changed. Reload before saving.')
        }
        const save = resource === 'channels' ? saveChannel : saveRule
        await save(db, key, prior, req.body, req.method === 'DELETE', config)
      }
      if (create)
        await db.query(
          `INSERT INTO app.idempotency(actor_id,route,key_digest,body_hmac,resource_id,status,expires_at)
       VALUES($1,$2,$3,$4,$5,$6,now()+interval '24 hours') ON CONFLICT(actor_id,route,key_digest)
       DO UPDATE SET resource_id=$5,body_hmac=$4,status=$6,expires_at=excluded.expires_at`,
          [actor.id, route, digest, body, target, status],
        )
      await audit(
        db,
        actor.id,
        resource + '.' + (op ?? req.method.toLowerCase()),
        resource,
        target,
        op ? { source: key } : {},
        req.id,
      )
      if (req.method !== 'DELETE') return one(db, resource, target)
    })
    if (!result) return reply.code(204).send()
    if (result.version) reply.header('etag', '"' + result.version + '"')
    if (create) reply.header('location', '/api/v1/' + resource + '/' + result.id)
    return reply.code(status).send(result)
  }
  for (const resource of Object.keys(queries)) {
    const base = '/api/v1/' + resource
    const filters = resource === 'deliveries' ? ['channelId', 'eventSeq', 'state', 'from', 'to'] : []
    server.get(
      base,
      guarded('operate', (req, _, actor) =>
        page(req, actor, config.secret, (...args) => list(pool, resource, ...args), filters),
      ),
    )
    server.get(
      base + '/:id',
      guarded('operate', async (req, reply) => {
        const item = await one(pool, resource, req.params.id)
        if (item.version) reply.header('etag', '"' + item.version + '"')
        return item
      }),
    )
    if (resource === 'deliveries') continue
    const admin = resource === 'channels'
    for (const method of ['POST', 'PUT', 'DELETE'])
      server.route({
        method,
        url: base + (method === 'POST' ? '' : '/:id'),
        handler: guarded(admin ? 'admin' : 'operate', (req, reply, actor) => write(req, reply, actor, resource), {
          write: true,
          recent: admin,
        }),
      })
  }
  server.post(
    '/api/v1/rules/preview',
    guarded('operate', async (req) => {
      check(typeof req.headers['idempotency-key'] === 'string' && /^[\w-]{8,128}$/.test(req.headers['idempotency-key']))
      return preview(pool, await ruleInput(pool, req.body))
    }, { write: true }),
  )
  for (const [resource, op] of [
    ['channels', 'test'],
    ['deliveries', 'replay'],
  ])
    server.post(
      '/api/v1/' + resource + '/:id/' + op,
      guarded('operate', (req, reply, actor) => write(req, reply, actor, 'deliveries', op), { write: true }),
    )
  server.get(
    '/api/v1/deliveries/:id/attempts',
    guarded('operate', async (req, _, actor) => {
      await one(pool, 'deliveries', req.params.id)
      return page(
        req,
        actor,
        config.secret,
        async (_, limit, offset) =>
          (
            await pool.query(
              `SELECT ordinal,
     started_at AS "startedAt",finished_at AS "finishedAt",outcome,safe_reason AS reason FROM app.attempt
     WHERE delivery_id=$1 ORDER BY ordinal LIMIT $2 OFFSET $3`,
              [req.params.id, limit, offset],
            )
          ).rows,
      )
    }),
  )
}
