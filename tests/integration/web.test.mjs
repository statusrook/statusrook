import { inspectContracts, spec } from './contracts.mjs'
import { createServer, request as upstreamRequest } from 'node:http'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { database, migrate, transaction } from '../../packages/db/src/index.mjs'
import { verifyAuthSchema } from '../../apps/app/src/auth/schema.mjs'
import { buildServer } from '../../apps/app/src/api/server.mjs'
import { keyring, open, seal, rotateChannels } from '../../apps/app/src/notifications/secrets.mjs'

const connect = (role) => database(dsn(role))
const dsn = (role) => `postgresql://${role}:fixture-only@postgres/statusrook_web`
const origin = 'https://statusrook.example.test'
const secret = randomBytes(32).toString('hex')
const password = 'Synthetic user fixture passphrase'
const newPassword = 'Another synthetic fixture passphrase'
const run = promisify(execFile)

test('the app shell and identity lifecycle use isolated PostgreSQL', { timeout: 60_000 }, async (t) => {
  const pool = connect('statusrook_app')
  const owner = connect('statusrook_owner')
  const config = { requestLimits: { read: 10000, write: 10000 }, origin, secret, ring:keyring({active:'web',keys:{web:randomBytes(32).toString('base64')}}),lookup:async()=> '93.184.216.34',development: false, pollFloor: 300, pauseDelivery: true }
  const inspect = inspectContracts(t)
  let server = inspect(await buildServer(pool, config))
  const workspace = await mkdtemp(join(tmpdir(), 'statusrook-test-'))
  const dbFile = join(workspace, 'database-url')
  await writeFile(dbFile, dsn('statusrook_app'), { mode: 0o600 })
  t.after(async () => {
    await server.close()
    await Promise.all([pool.end(), owner.end()])
    await rm(workspace, { recursive: true })
  })

  const host = (command, args = [], extra = {}) => run(process.execPath,
    ['apps/app/src/cli/host.mjs', command, ...args], {
      env: { PATH: process.env.PATH, APP_DB_URL_FILE: dbFile, ...extra },
    })
  const req = (method, url, { body, session, requestOrigin = origin, headers = {}, remoteAddress } = {}) =>
    server.inject({
      method, url, payload: body, remoteAddress,
      headers: {
        origin: requestOrigin,
        ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrfToken } : {}),
        ...headers,
      },
    })
  async function login(email, pass = password) {
    const result = await req('POST', '/api/auth/sign-in/email', { body: { email, password: pass } })
    assert.equal(result.statusCode, 200, 'fixture login')
    assert.deepEqual(result.json(), { ok: true })
    const cookies = result.headers['set-cookie']
    assert.ok(Array.isArray(cookies) && cookies.length >= 2)
    const signed = cookies.find((entry) => entry.startsWith('__Host-statusrook='))
    assert.match(signed, /; Secure(?:;|$)/)
    assert.match(signed, /; HttpOnly(?:;|$)/)
    const cookie = signed.split(';')[0]
    const response = await req('GET', '/api/v1/session', { headers: { cookie } })
    assert.equal(response.statusCode, 200)
    return { cookie, ...response.json() }
  }

  assert.equal((await req('GET', '/api/v1/live')).statusCode, 200)
  assert.deepEqual((await req('GET', '/api/v1/ready')).json(), { ok: false })
  await migrate(owner)
  await verifyAuthSchema(pool)
  assert.deepEqual((await req('GET', '/api/v1/ready')).json(), { ok: true })

  await t.test('one origin serves shell, assets and problem responses', async () => {
    const home = await req('GET', '/')
    assert.equal(home.statusCode, 200)
    assert.match(home.headers['content-security-policy'], /script-src 'self'/)
    const assets = [...home.body.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(assets, ['/assets/statusrook.css','/assets/statusrook.js','#view','/'])
    assert.match(home.body, /<div id="view" tabindex="-1">/)
    for (const path of assets.filter((url) => url.startsWith('/'))) {
      assert.equal((await req('GET', path)).statusCode, 200)
    }
    const miss = await req('GET', '/api/v1/missing')
    assert.equal(miss.statusCode, 404)
    assert.match(miss.headers['content-type'], /application\/problem\+json/)
    assert.equal((await req('POST', '/api/auth/sign-up/email', { body: {} })).statusCode, 404)
  })

  const adminEmail = 'admin@example.test'
  let admin
  await t.test('host claim and offline recovery stay single-use', async () => {
    assert.deepEqual((await req('GET', '/api/v1/setup')).json(), { claimed: false })
    const initialToken = (await host('setup-token')).stdout.trim()
    const claimBody = { email: adminEmail, name: 'Pilot Admin', zone: 'UTC', password, token: initialToken }
    await owner.query("UPDATE app.bootstrap SET expires_at=now()-interval '1 second'")
    assert.equal((await req('POST','/api/v1/setup',{body: claimBody})).statusCode, 403)
    const freshToken = (await host('setup-token')).stdout.trim()
    const answers = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      req('POST', '/api/v1/setup', {
        body: { ...claimBody, token: freshToken },
        remoteAddress: '127.0.0.' + (index+2),
      })))
    assert.equal(answers.filter((answer) => answer.statusCode === 201).length, 1)
    assert.ok(answers.every((answer) => [201, 409, 429].includes(answer.statusCode)), 'race statuses are bounded')
    const replay = await req('POST', '/api/v1/setup', { body: { ...claimBody, token: freshToken }, remoteAddress: '127.0.0.50' })
    assert.equal(replay.statusCode, 409)
    admin = await login(adminEmail)
    const reset = (await host('reset-admin', [admin.id])).stdout.trim()
    assert.equal((await req('GET','/api/v1/session',{session:admin})).statusCode,401)
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:reset,password:newPassword}})).statusCode,204)
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:reset,password}})).statusCode,403)
    admin = await login(adminEmail, newPassword)
  })

  await t.test('administrator resumes onboarding across restarts', async () => {
    assert.equal(admin.setup.step, 'smtp')
    assert.equal(admin.setup.origin, origin)
    assert.equal((await req('POST','/api/v1/setup/skip-smtp',{session:admin,body:{}})).statusCode,204)
    await server.close()
    server = inspect(await buildServer(pool,config))
    assert.equal((await req('GET','/api/v1/session',{session:admin})).json().setup.step,'provider')
    assert.deepEqual((await req('GET','/api/v1/setup')).json(),{claimed:true})
  })

  await t.test('scoped token, secret-free replay, conditional revocation and transactional expiry',async()=>{
    const path='/api/v1/tokens'
    const body={scopes:['status:read'],expiresAt:new Date(Date.now()+3600000).toISOString()}
    const headers={'idempotency-key':randomUUID()}
    const issue=()=>req('POST',path,{session:admin,headers,body})
    const created=await issue()
    assert.equal(created.statusCode,201)
    const {id,secret}=created.json()
    assert.ok(secret)
    assert.deepEqual((await issue()).json(),{id})
    const read=(route,token=secret)=>req('GET',route,{session:admin,headers:{authorization:'Bearer '+token}})
    assert.equal((await read('/api/v1/overview')).statusCode,200)
    assert.equal((await read('/api/v1/providers')).statusCode,403)
    assert.equal((await read('/api/v1/users')).statusCode,403)
    assert.equal((await read('/api/v1/events')).statusCode,403)
    assert.equal((await read(path)).statusCode,403)
    const url=path+'/'+id
    const item=await req('GET',url,{session:admin})
    assert.equal(item.statusCode,200)
    assert.ok(!item.body.includes(secret))
    const revoke=tag=>req('DELETE',url,{session:admin,headers:{'if-match':tag}})
    assert.equal((await revoke('wrong')).statusCode,412)
    assert.equal((await revoke(item.headers.etag)).statusCode,204)
    assert.equal((await read('/api/v1/overview')).statusCode,401)
    headers['idempotency-key']=randomUUID()
    const expired=(await issue()).json()
    await owner.query('UPDATE app.api_token SET expires_at=now() WHERE id=$1',[expired.id])
    assert.equal((await read('/api/v1/overview',expired.secret)).statusCode,401)
    await assert.rejects(transaction(pool,async db=>{
      await db.query('SELECT app.prune_expired()')
      assert.equal((await db.query('SELECT FROM app.api_token WHERE id=$1',[expired.id])).rowCount,0)
      throw new Error('interrupted')
    }),/interrupted/)
    assert.equal((await pool.query('SELECT FROM app.api_token WHERE id=$1',[expired.id])).rowCount,1)
    await pool.query('SELECT app.prune_expired()')
    assert.equal((await pool.query('SELECT FROM app.api_token WHERE id=$1',[expired.id])).rowCount,0)
    assert.equal((await pool.query('SELECT FROM app.api_token WHERE id=$1',[id])).rowCount,1)
    assert.ok(!(await req('GET','/api/v1/audit',{session:admin})).body.includes(secret))
  })

  await t.test('catalog filters, bounded scopes, monitor history and independent health episodes',async()=>{
    const component=randomUUID(),region=randomUUID(),other=randomUUID()
    await owner.query(`INSERT INTO catalog.provider(id,name,aliases,category,homepage,definition_hash,capabilities)
      VALUES ('demo','Demo Cloud','{Nimbus}','cloud','https://example.org',decode(repeat('aa',32),'hex'),'["regions","components"]'),
      ('other','Other','{}','saas','https://other.example.org',decode(repeat('ab',32),'hex'),'[]'),
      ('held','Held','{}','saas','https://held.example.org',decode(repeat('cd',32),'hex'),'[]')`)
    await owner.query(`INSERT INTO catalog.source(provider_id,source_key,adapter,origin,interval_s,coverage)
      SELECT id,'feed',CASE WHEN id='other' THEN 'better-stack' ELSE 'json' END,homepage,300,'snapshot' FROM catalog.provider WHERE id<>'held'`)
    await owner.query(`INSERT INTO catalog.dimension(id,provider_id,kind,upstream_key,label) VALUES
      ($1,'demo','component','api','API'),($2,'demo','region','west','West'),($3,'demo','region','east','East')`,[component,region,other])
    await owner.query("INSERT INTO catalog.scope(provider_id,mode,component_id,region_id) VALUES('demo','specific',$1,$2)",[component,region])
    const get=async path=>{
      const response=await req('GET','/api/v1/'+path,{session:admin})
      assert.equal(response.statusCode,200,response.body)
      return response.json()
    }
    const query='providers?q=NIMb&category=ClOud&region=wEST&capability=COMPONENTS'
    const [provider]=(await get(query+'&monitored=false')).items
    assert.equal(provider.id,'demo')
    assert.match(provider.limitations[0],/Mapped JSON/)
    assert.match((await get('providers/other')).limitations[0],/Better Stack public snapshots may be cached/)
    for (const [adapter, warning] of [['aws', /Account impact/], ['azure', /Subscription/], ['custom-api', /Closure alone/]]) {
      await owner.query("UPDATE catalog.source SET adapter=$1,coverage='events' WHERE provider_id='other'", [adapter])
      const { limitations } = await get('providers/other')
      assert.match(limitations[0], /cannot establish an all-clear/)
      assert.match(limitations[1], warning)
    }
    await owner.query("UPDATE catalog.source SET adapter='better-stack',coverage='snapshot' WHERE provider_id='other'")
    assert.equal((await get('providers/held')).retired,true)
    const page=await get('providers?limit=1')
    assert.ok(page.nextCursor)
    assert.equal((await get('providers?limit=1&cursor='+page.nextCursor)).items.length,1)
    const data={providerId:'demo',name:'Main',components:[],regions:[],enabled:true,includeUnspecified:false}
    const headers={'idempotency-key':randomUUID()}
    const post=(body,h=headers)=>req('POST','/api/v1/monitors',{session:admin,body,headers:h})
    assert.equal((await post({...data,providerId:'held'})).statusCode,409)
    assert.equal((await post({...data,components:[component],regions:[other]})).statusCode,400)
    assert.equal((await post(data,{...headers,'x-csrf-token':'bad'})).statusCode,403)
    const created=await post(data)
    assert.equal(created.statusCode,201,created.body)
    const monitor=created.json()
    assert.equal((await get('monitors/'+monitor.id)).id,monitor.id)
    assert.equal((await get('session')).setup.step,'complete')
    assert.deepEqual(monitor.components,[])
    assert.equal((await post(data)).json().id,monitor.id)
    assert.equal((await post({...data,name:'Another'})).statusCode,409)
    assert.equal((await get(query+'&monitored=true')).items.length,1)
    const update=(body,version)=>req('PUT','/api/v1/monitors/'+monitor.id,{session:admin,body,headers:{'if-match':'"'+version+'"'}})
    assert.equal((await update({...data,components:[component],regions:[region]},1)).statusCode,200)
    assert.equal((await update(data,1)).statusCode,412)
    assert.equal((await update({...data,enabled:false},2)).statusCode,200)
    const history=(await pool.query('SELECT * FROM watch.period WHERE monitor_id=$1 ORDER BY revision',[monitor.id])).rows
    assert.equal(history.length,2)
    assert.ok(history.every(row=>row.end_at))
    assert.deepEqual(history[1].frozen_selection.regions,[region])
    assert.equal((await update(data,3)).statusCode,200)
    assert.equal((await post({...data,providerId:'other'},{'idempotency-key':randomUUID()})).statusCode,201)
    await owner.query(`INSERT INTO ingest.heartbeat(worker,build,catalog_hash,seen_at) VALUES('collector','test','empty',now());
      INSERT INTO ingest.poll(source_id,due_at,last_valid,valid_until,errors,error_code)
      SELECT id,now()+interval '5 minutes',now()-interval '1 hour',
      CASE WHEN provider_id='demo' THEN now()-interval '20 seconds' ELSE now()+interval '5 minutes' END,
      CASE WHEN provider_id='demo' THEN 1 ELSE 0 END,CASE WHEN provider_id='demo' THEN 'transport' END FROM catalog.source`)
    await owner.query(`INSERT INTO catalog.scope(provider_id,mode) SELECT provider_id,'global' FROM catalog.source;
      INSERT INTO facts.state(source_id,provider_id,scope_id,observed_at,since_at,impact)
      SELECT s.id,s.provider_id,c.id,now(),now(),
      (CASE WHEN s.provider_id='demo' THEN 'major' ELSE 'operational' END)::facts.impact
      FROM catalog.source s JOIN catalog.scope c USING(provider_id) WHERE c.mode='global'`)
    await owner.query(`INSERT INTO facts.incident(provider_id,source_id,external_key,kind,phase,impact,title,first_seen,last_seen,scheduled_start)
      SELECT provider_id,id,'work','maintenance','planned','unknown','Database',now(),now(),now() FROM catalog.source WHERE provider_id='demo';
      INSERT INTO facts.incident_scope SELECT i.id,s.id,s.provider_id FROM catalog.scope s JOIN facts.incident i USING(provider_id) WHERE s.mode='specific';
      INSERT INTO facts.revision(incident_id,upstream_revision,content_hash,reported_at,observed_at,phase,impact,scope_snapshot)
      SELECT id,n::text,decode(repeat('ab',32),'hex'),now()-n*interval '1 day',now()+n*interval '1 second','planned','unknown','[]'
      FROM facts.incident CROSS JOIN generate_series(1,2) n`)
    await owner.query("UPDATE facts.counter SET history_floor=now()-interval '45 days'")
    assert.equal((await req('GET','/api/v1/reports?preset=90d',{session:admin})).statusCode,422)
    const reportPath = 'reports?preset=7d&monitorId=' + monitor.id + '&providerId=demo&componentId=' + component + '&regionId=' + region
    const report = await get(reportPath)
    assert.equal(report.rows.length,1)
    assert.equal(report.rows[0].maintenanceEvents,1)
    assert.equal((await get(reportPath.replace(region,other))).rows[0].maintenanceEvents,0)
    const range = reportPath.replace('preset=7d', 'from=' + report.from + '&to=' + report.to)
    const csv = await req('GET','/api/v1/' + range,{session:admin,headers:{accept:'text/csv'}})
    assert.equal(csv.statusCode,200,csv.body)
    assert.match(csv.headers['content-type'],/text\/csv/)
    const { reportCsv } = await import('../../apps/app/src/web/report-csv.js')
    assert.equal(csv.body,[...reportCsv(report)].join(''))
    assert.equal((await req('GET','/api/v1/reports?preset=7d')).statusCode,401)
    assert.equal((await req('GET','/api/v1/reports?from=2021-01-01T00:00:00Z&to=2024-01-01T00:00:00Z',{session:admin})).statusCode,400)
    const [work]=(await get('incidents?kind=maintenance&monitorId='+monitor.id)).items
    assert.equal(work.scheduledEnd,null)
    assert.equal(work.phase,'scheduled')
    assert.equal(work.scopes[0].component,'API')
    assert.equal((await get('incidents?regionId='+other)).items.length,0)
    const detail='incidents/'+work.id
    assert.equal((await get(detail)).sourceKey,'feed')
    const historyRows=(await get(detail+'/revisions')).items
    assert.equal(historyRows[0].late,true)
    assert.ok(historyRows[0].reportedAt<historyRows[1].reportedAt)
    await owner.query("UPDATE facts.incident SET phase='cancelled'")
    assert.equal((await get(detail)).phase,'cancelled')
    const snapshot=await get('overview')
    const rows=snapshot.items
    assert.equal(rows.find(m=>m.providerId==='demo').lastReportedImpact,'major')
    assert.equal(rows.find(m=>m.providerId==='demo').impact,'unknown')
    assert.equal(rows.find(m=>m.providerId==='other').impact,'operational')
    const sweep=()=>pool.query('SELECT app.sweep_health()')
    await assert.rejects(pool.query("UPDATE app.health_episode SET restored_at=now()"),{code:'42501'})
    await sweep()
    const current=await get('health')
    assert.equal(current.collectorRunning,true)
    assert.deepEqual(current.sources.map(s=>s.freshness),['stale','fresh'])
    await owner.query("UPDATE ingest.heartbeat SET seen_at=now()-interval '61 seconds'")
    await Promise.all([sweep(),sweep()])
    assert.equal((await get('health')).collectorRunning,false)
    assert.equal((await get('ready')).ok,true)
    await owner.query('UPDATE ingest.heartbeat SET seen_at=now(); UPDATE ingest.poll SET valid_until=now()+interval \'5 minutes\',errors=0,error_code=NULL')
    await sweep()
    assert.deepEqual((await pool.query('SELECT type FROM facts.event ORDER BY seq')).rows.map(r=>r.type),
      ['health-open','health-open','health-restored','health-restored'])
    assert.equal((await get('overview')).items.length,2)
    const {changes}=await import('../../apps/app/src/api/events.mjs')
    assert.deepEqual((await changes(pool,snapshot.asOfSeq,true)).map(e=>e.seq),['1','2','3','4'])
    assert.deepEqual((await changes(pool,'1',true)).map(e=>e.seq),['2','3','4'])
    assert.ok((await changes(pool,'0',false)).every(e=>!e.data))
    assert.equal(await changes(pool,'5',true),null)
    await owner.query("UPDATE facts.counter SET last_event=1001")
    assert.equal(await changes(pool,'0',true),null)
    await owner.query("UPDATE facts.counter SET last_event=4")
    assert.equal((await req('GET','/api/v1/events?after=bad',{session:admin})).statusCode,400)
    assert.match((await req('GET','/api/v1/events?after=99',{session:admin})).body,/event: reset/)
    const streamingAdmin=await login(adminEmail,newPassword)
    const endpoint=await server.listen({port:0,host:'127.0.0.1'})
    const proxy=createServer((incoming,outgoing)=>{
      const upstream=upstreamRequest(endpoint+incoming.url,{headers:{
        cookie:incoming.headers.cookie, 'last-event-id':incoming.headers['last-event-id'],
        'x-forwarded-host':'untrusted.invalid', 'x-forwarded-proto':'http'
      }},response=>{
        outgoing.writeHead(response.statusCode,response.headers)
        response.pipe(outgoing)
      })
      upstream.on('error',()=>outgoing.destroy())
      outgoing.on('close',()=>upstream.destroy())
      incoming.pipe(upstream)
    })
    await new Promise((resolve,reject)=>proxy.once('error',reject).listen(0,'127.0.0.1',resolve))
    try {
      const response=await fetch('http://127.0.0.1:'+proxy.address().port+'/api/v1/events?after=99',{
        headers:{cookie:streamingAdmin.cookie,'last-event-id':'2'},signal:AbortSignal.timeout(10000)})
      assert.equal(response.headers.get('x-accel-buffering'),'no')
      const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
      let received=''
      while (!received.includes('id: 4')) {
        const {value,done}=await reader.read()
        assert.equal(done,false,received)
        received+=value
      }
      assert.match(received,/id: 3\nevent: change/)
      assert.doesNotMatch(received,/id: 2/)
      assert.equal((await req('POST','/api/auth/sign-out',{session:streamingAdmin,body:{}})).statusCode,200)
      for (;;) {
        const {value,done}=await reader.read()
        if(done)break
        received+=value
      }
      assert.match(received,/event: revoked/)
    } finally {
      proxy.closeAllConnections()
      proxy.close()
      await server.close()
      server=inspect(await buildServer(pool,config))
    }
    assert.equal((await req('DELETE','/api/v1/monitors/'+monitor.id,{session:admin,headers:{'if-match':'"4"'}})).statusCode,204)
    assert.equal((await get('monitors')).items.length,1)
    assert.equal((await req('GET','/api/v1/'+detail,{session:admin})).statusCode,404)
  })

  await t.test('RBAC, CSRF, forwarding headers, expiry, settings and user lifecycle', async (t) => {
    const people = {}
    for (const role of ['viewer','operator']) {
      const email = role + '@example.test'
      const create = {session:admin,body:{name:role,role,email},headers:{'idempotency-key':randomUUID()}}
      const created = await req('POST','/api/v1/users',create)
      assert.deepEqual((await req('POST','/api/v1/users',create)).json(),{id:created.json().id})
      assert.equal((await req('POST','/api/v1/users',{...create,body:{...create.body,name:'Other'}})).statusCode,409)
      assert.equal(created.statusCode,201)
      const { token, id } = created.json()
      assert.equal((await req('POST','/api/v1/password-setup',{body:{token,password},remoteAddress:'127.0.0.70'})).statusCode,204)
      people[role] = await login(email)
      assert.equal(people[role].id,id)
      assert.equal((await req('GET','/api/v1/overview',{session:people[role]})).statusCode,200)
      assert.equal((await req('GET','/api/v1/settings',{session:people[role]})).statusCode,403)
    }
    await t.test('OpenAPI minimum roles, audit filters and signed cursors', async () => {
      for (const [path, verbs] of Object.entries(spec.paths)) {
        if (path.endsWith('/identity')) continue // configured issuer suite
        for (const [verb, operation] of Object.entries(verbs)) {
          const role = operation['x-minimum-role']
          const url = '/api/v1'+path.replace('{id}',people.viewer.id)
          if (role === 'public') continue
          const method = verb.toUpperCase()
          const body = ['POST','PUT'].includes(method) ? {} : undefined
          assert.equal((await req(method,url,{body})).statusCode,401,operation.operationId)
          for (const session of role === 'admin' ? [people.viewer,people.operator] : role === 'operator' ? [people.viewer] : []) {
            assert.equal((await req(method,url,{body,session})).statusCode,403,operation.operationId)
          }
        }
      }
      const read = url => req('GET','/api/v1/'+url,{session:admin})
      for (const route of ['users','audit']) {
        const first = (await read(route+'?limit=1')).json()
        assert.equal(first.items.length,1)
        assert.ok(first.nextCursor)
        const next = route+'?limit=1&cursor='+first.nextCursor
        assert.notEqual((await read(next)).json().items[0].id,first.items[0].id)
        assert.equal((await read(next+'x')).statusCode,400)
        assert.equal((await read(route+'?limit=0')).statusCode,400)
      }
      assert.equal((await read('audit?from=bad')).statusCode,400)
      assert.equal((await read('audit?from=2025-02-29T00:00:00Z')).statusCode,400)
      assert.equal((await read('audit?to=2001-01-01T00:00:00Z')).json().items.length,0)
      const path='users/'+people.viewer.id
      assert.equal((await read(path)).headers.etag,'"0"')
      assert.equal((await req('DELETE','/api/v1/'+path,{session:admin})).statusCode,428)
      assert.equal((await req('DELETE','/api/v1/'+path,{session:admin,headers:{'if-match':'"2"'}})).statusCode,412)
    })
    assert.equal((await req('POST','/api/v1/monitors',{session:people.viewer,body:{}})).statusCode,403)
    assert.equal((await req('POST','/api/v1/setup/skip-smtp',{session:people.operator,body:{}})).statusCode,403)
    assert.equal((await req('GET','/api/v1/health',{session:people.viewer})).statusCode,403)
    assert.equal((await req('GET','/api/v1/health',{session:people.operator})).statusCode,200)
    assert.equal((await req('GET','/api/v1/health',{session:admin})).statusCode,200)
    await t.test('viewer read scopes, owner isolation and bound pagination',async()=>{
      const path='/api/v1/tokens'
      const session=people.viewer
      const body={scopes:['catalog:read','history:read','reports:read'],expiresAt:new Date(Date.now()+3600000).toISOString()}
      const issue=async()=>req('POST',path,{session,headers:{'idempotency-key':randomUUID()},body})
      const {id,secret}=(await issue()).json()
      assert.equal((await issue()).statusCode,201)
      const read=route=>req('GET','/api/v1/'+route,{headers:{authorization:'Bearer '+secret}})
      for(const route of ['providers','incidents','reports?preset=24h']) assert.equal((await read(route)).statusCode,200,route)
      assert.equal((await read('overview')).statusCode,403)
      assert.equal((await req('GET',path+'/'+id,{session:admin})).statusCode,404)
      const page=(await req('GET',path+'?limit=1',{session})).json()
      assert.ok(page.nextCursor)
      const next=path+'?limit=1&cursor='+page.nextCursor
      assert.equal((await req('GET',next,{session:admin})).statusCode,400)
      const last=(await req('GET',next,{session})).json()
      assert.equal(last.nextCursor,null)
      assert.notEqual(last.items[0].id,page.items[0].id)
    })
    await t.test('notification editor, preview, rotation, test isolation, history and audited replay',async()=>{
      const operator=people.operator
      const path='/api/v1/'
      const call=(method,url,session,body,headers={})=>req(method,path+url,{session,body,headers})
      const post=(url,body,session=operator,key=randomUUID())=>call('POST',url,session,body,{'idempotency-key':key})
      const get=async url=>{
        const response=await call('GET',url,operator)
        assert.equal(response.statusCode,200,response.body)
        return response.json()
      }
      const secret='STATUSROOK_CANARY_'+randomBytes(32).toString('hex')
      const denied=await call('GET','users',operator,undefined,{authorization:'Bearer '+secret})
      assert.equal(denied.statusCode,401)
      assert.equal(denied.headers['cache-control'],'no-store')
      assert.ok(!JSON.stringify([denied.headers,denied.body]).includes(secret))
      for (const [kind,url] of Object.entries({
        slack:'https://hooks.slack.com/services/T/B/'+secret,
        discord:'https://discord.com/api/webhooks/123/'+secret,
        teams:'https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?sp=%2Ftriggers&sig='+secret
      })) {
        const input={kind,label:kind,enabled:false,secretConfig:{url}}
        assert.equal((await post('channels',input)).statusCode,403)
        const result=await post('channels',input,admin)
        assert.equal(result.statusCode,201)
        assert.ok(!result.body.includes(secret))
        const {rows:[saved]}=await pool.query('SELECT encrypted_config,config_redacted FROM app.channel WHERE id=$1',[result.json().id])
        assert.ok(!saved.encrypted_config.includes(Buffer.from(secret)))
        assert.ok(!JSON.stringify(saved.config_redacted).includes(secret))
        const resource='channels/'+result.json().id
        assert.ok(!JSON.stringify(await get(resource)).includes(secret))
        assert.equal((await call('DELETE',resource,admin,undefined,{'if-match':'"1"'})).statusCode,204)
      }
      const body={kind:'webhook',enabled:true,label:'Alerts',secretConfig:{url:'https://notify.example.org/private',signingSecret:secret}}
      assert.equal((await post('channels',body)).statusCode,403)
      assert.equal((await post('channels',{...body,secretConfig:{...body.secretConfig,url:'https://127.0.0.1/'}},admin)).statusCode,422)
      const created=await post('channels',body,admin)
      assert.equal(created.statusCode,201,created.body)
      const channel=created.json()
      assert.equal((await call('GET','channels',people.viewer)).statusCode,403)
      assert.ok(!JSON.stringify(await get('channels')).includes(secret))
      assert.equal((await get('channels/'+channel.id)).secretConfig,undefined)
      const [monitor]=(await get('monitors')).items
      const rule={name:'Health',enabled:true,monitorIds:[monitor.id],channelIds:[channel.id],severityFloor:'unknown',kinds:['health'],transitions:['unavailable','restored']}
      const preview=await post('rules/preview',rule)
      assert.equal(preview.statusCode,200,preview.body)
      assert.deepEqual(preview.json(),{matchingEvents:2,destinations:1})
      const saved=await post('rules',rule)
      assert.equal(saved.statusCode,201,saved.body)
      const updated=await call('PUT','rules/'+saved.json().id,operator,{...rule,enabled:false},{'if-match':'"1"'})
      assert.equal(updated.statusCode,200,updated.body)
      assert.equal(updated.json().version,2)
      assert.equal((await get('rules')).items.length,1)
      assert.equal((await get('rules/'+saved.json().id)).version,2)
      assert.equal((await call('DELETE','rules/'+saved.json().id,operator,undefined,{'if-match':'"2"'})).statusCode,204)
      const testKey=randomUUID()
      const test=(await post('channels/'+channel.id+'/test',{},operator,testKey)).json()
      assert.equal(test.test,true)
      assert.equal(test.eventSeq,null)
      assert.equal((await post('channels/'+channel.id+'/test',{},operator,testKey)).json().id,test.id)
      const rotate=await call('PUT','channels/'+channel.id,admin,{...body,secretConfig:{...body.secretConfig,signingSecret:randomBytes(32).toString('hex')}},{'if-match':'"1"'})
      assert.equal(rotate.statusCode,200,rotate.body)
      const {claim}=await import('../../apps/app/src/notifications/dispatch.mjs')
      await claim(pool,test.id,['webhook'])
      assert.equal((await get('deliveries/'+test.id)).state,'suppressed')
      const {rows:[failed]}=await pool.query(`INSERT INTO app.delivery(event_seq,channel_id,channel_version,state,dedup_key)
        VALUES(1,$1,2,'dead','test-replay') RETURNING id`,[channel.id])
      const query='deliveries?state=dead&channelId='+channel.id+'&eventSeq=1&from=2000-01-01T00:00:00Z'
      assert.deepEqual((await get(query)).items.map(row=>row.id),[failed.id])
      assert.equal((await get(query+'&to=2001-01-01T00:00:00Z')).items.length,0)
      const key=randomUUID()
      const replay=()=>post('deliveries/'+failed.id+'/replay',{},operator,key)
      const [a,b]=await Promise.all([replay(),replay()])
      assert.equal(a.statusCode,202,a.body)
      assert.equal(a.json().id,b.json().id)
      assert.equal((await pool.query("SELECT FROM app.audit WHERE action='deliveries.replay'")).rowCount,1)
      assert.ok(!(await call('GET','audit',admin)).body.includes(secret))
      assert.equal((await get('deliveries/'+failed.id+'/attempts')).items.length,0)
      const edit=await call('PUT','channels/'+channel.id,admin,{kind:'webhook',label:'New label',enabled:true},{'if-match':'"2"'})
      assert.equal(edit.statusCode,200,edit.body)
      assert.equal(edit.json().configured,true)
      assert.equal((await call('DELETE','channels/'+channel.id,admin,undefined,{'if-match':'"3"'})).statusCode,204)
    })
    const canary = 'Synthetic canary instance name'
    const values = { name: canary, zone:'America/Chicago', retentionDays:90, intervalFloorSeconds:300, deliveryPaused:true }
    const current = (await req('GET','/api/v1/settings',{session:admin})).headers.etag
    assert.ok(current)
    const writeSettings = (overrides) => req('PUT','/api/v1/settings',{session:admin,body:values,headers:{'if-match':current},...overrides})
    assert.equal((await writeSettings({headers:{}})).statusCode,428)
    assert.equal((await writeSettings({requestOrigin:'https://different.example.test',headers:{
      'x-forwarded-host':'statusrook.example.test','x-forwarded-for':'127.0.0.1','x-forwarded-proto':'https',
    }})).statusCode,403)
    assert.equal((await writeSettings({headers:{'x-csrf-token':people.viewer.csrfToken}})).statusCode,403)
    assert.equal((await writeSettings({body:{...values,intervalFloorSeconds:60}})).statusCode,400)
    assert.equal((await writeSettings({body:{...values,deliveryPaused:false}})).statusCode,400)
    assert.equal((await writeSettings({body:{...values,zone:'Not/A_Time_Zone'}})).statusCode,400)
    const updated = await writeSettings()
    assert.equal(updated.statusCode,200)
    assert.equal((await writeSettings({headers:{'if-match':current}})).statusCode,412)
    const disable = (id, role) => req('PUT','/api/v1/users/'+id,{session:admin,body:{enabled:false,role},headers:{'if-match':'"0"'}})
    assert.equal((await disable(admin.id,'admin')).statusCode,409)
    assert.equal((await disable(people.viewer.id,'viewer')).statusCode,200)
    assert.equal((await req('GET','/api/v1/session',{session:people.viewer})).statusCode,401)
    assert.notEqual((await req('POST','/api/auth/sign-in/email',{body:{email:'viewer@example.test',password}})).statusCode,200)

    const resetHeaders={'idempotency-key':randomUUID()}
    const reset=()=>req('POST','/api/v1/users/'+people.operator.id+'/reset',{session:admin,body:{},headers:resetHeaders})
    const issued=await reset()
    assert.deepEqual((await reset()).json(),{id:people.operator.id})
    assert.equal((await req('DELETE','/api/v1/users/'+people.viewer.id,{session:admin,headers:{'if-match':'"1"'}})).statusCode,204)
    assert.equal(issued.statusCode,201)
    await owner.query("UPDATE app.password_setup SET expires_at=now()-interval '1 second' WHERE user_id=$1",[people.operator.id])
    assert.equal((await req('POST','/api/v1/password-setup',{body:{token:issued.json().token,password},remoteAddress:'127.0.0.70'})).statusCode,403)
    const operator = await login('operator@example.test')
    await owner.query("UPDATE auth.session SET last_activity_at=now()-interval '31 minutes' WHERE user_id=$1",[operator.id])
    assert.equal((await req('GET','/api/v1/session',{session:operator})).statusCode,401)
    const absolute = await login('operator@example.test')
    await owner.query("UPDATE auth.session SET created_at=now()-interval '13 hours' WHERE user_id=$1",[absolute.id])
    assert.equal((await req('GET','/api/v1/session',{session:absolute})).statusCode,401)

    await server.close()
    server = inspect(await buildServer(pool,config))
    const persisted = await req('GET','/api/v1/settings',{session:admin})
    assert.equal(persisted.json().name,canary)
    const audit = await req('GET','/api/v1/audit',{session:admin})
    assert.ok(audit.json().items.some((entry) => entry.action === 'settings.update'))
    for (const sensitive of [canary,password,newPassword,issued.json().token]) assert.ok(!audit.body.includes(sensitive))
    assert.equal((await req('POST','/api/auth/sign-out',{session:admin,body:{}})).statusCode,200)
    assert.equal((await req('GET','/api/v1/session',{session:admin})).statusCode,401)
  })

  await t.test('channel secret encryption rejects tampering and rotates in stages without logs', async () => {
    const keys = { old:randomBytes(32).toString('base64'), current:randomBytes(32).toString('base64') }
    const first = keyring({active:'old',keys:{old:keys.old}})
    const stage = keyring({active:'current',keys})
    const id = randomUUID()
    const value = {signingKey:'fixture-canary-private-content'}
    const wrapped = seal(id,value,first)
    assert.deepEqual(open(id,wrapped,first),value)
    assert.throws(() => open(randomUUID(),wrapped,first), /could not be opened/)
    const changed = Buffer.from(wrapped.ciphertext)
    changed[changed.length-1] ^= 1
    assert.throws(() => open(id,{...wrapped,ciphertext:changed},first), /could not be opened/)
    assert.throws(() => open(id,wrapped,keyring({active:'old',keys:{old:randomBytes(32).toString('base64')}})), /could not be opened/)
    await pool.query(`INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config)
      VALUES($1,'webhook','Fixture',$2,$3,$4)`, [id,wrapped.keyId,wrapped.nonce,wrapped.ciphertext])
    const mounted = join(workspace,'keyring')
    await writeFile(mounted, JSON.stringify({active:'current',keys}),{mode:0o600})
    const rotated = await host('rotate-keys',[],{KEYRING_FILE:mounted})
    assert.equal(rotated.stdout.trim(),'1')
    assert.ok(!(rotated.stdout+rotated.stderr).includes(value.signingKey))
    const {rows:[record]} = await pool.query(`SELECT key_id AS "keyId",nonce,encrypted_config AS ciphertext
      FROM app.channel WHERE id=$1`, [id])
    assert.deepEqual(open(id,record,keyring({active:'current',keys:{current:keys.current}})),value)
    assert.equal(await transaction(pool,(client) => rotateChannels(client,stage)),0)
  })
})
