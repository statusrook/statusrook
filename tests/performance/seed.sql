INSERT INTO catalog.provider(id,name,category,homepage,definition_hash)
SELECT 'bench-'||i,'Bench '||i,'cloud','https://example.org',decode(repeat('aa',32),'hex')
FROM generate_series(1,250) i;
INSERT INTO catalog.source(provider_id,source_key,adapter,origin,interval_s,coverage)
SELECT id,'feed','statuspage','https://example.org',300,'snapshot' FROM catalog.provider;
INSERT INTO watch.monitor(provider_id,name) SELECT id,name FROM catalog.provider;
INSERT INTO watch.period(monitor_id,start_at,revision,frozen_selection)
SELECT id,now(),1,'{"components":[],"regions":[],"includeUnspecified":true}' FROM watch.monitor;
INSERT INTO catalog.scope(provider_id,mode) SELECT id,'global' FROM catalog.provider;
INSERT INTO ingest.poll(source_id,due_at,last_valid,valid_until)
SELECT id,now()+interval '300 seconds',now(),now()+interval '900 seconds' FROM catalog.source;
INSERT INTO facts.state(source_id,provider_id,scope_id,observed_at,since_at,impact)
SELECT s.id,s.provider_id,c.id,now(),now(),'operational' FROM catalog.source s JOIN catalog.scope c USING(provider_id);
INSERT INTO app.rule(logical_rule_id,version,name,severity_floor,kinds,transitions,active_from_seq)
VALUES(gen_random_uuid(),1,'Bench','partial','{incident}','{opened,reopened,resolved}',1);
INSERT INTO app.rule_monitor SELECT r.id,m.id FROM app.rule r CROSS JOIN watch.monitor m;
