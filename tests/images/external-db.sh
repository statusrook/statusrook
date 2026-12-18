#!/usr/bin/env bash
set -euo pipefail
umask 077
dir=$(mktemp -d)
project="sr-external-$$"
compose=(docker compose -p "$project" -f "$dir/docker-compose-external.yml")
cleanup() {
  docker rm -fv "$project-db" >/dev/null 2>&1 || true
  "${compose[@]}" down --volumes
  rm -rf "$dir"
}
trap cleanup EXIT
cp docker-compose-external.yml "$dir/"
export PUBLIC_URL=https://status.example.org APP_PORT=0 DELIVERY_PAUSED=true
mkdir -p "$dir/secrets/production"
secrets="$dir/secrets/production"
openssl req -newkey rsa:2048 -nodes -x509 -days 1 -subj /CN=external-db \
  -addext subjectAltName=DNS:external-db -keyout "$dir/server.key" -out "$secrets/db-ca.pem" 2>/dev/null
for role in app collector owner; do
  printf 'postgresql://statusrook_%s:fixture-only@external-db/statusrook?sslmode=verify-full&sslrootcert=/run/secrets/db_ca' "$role" > "$secrets/$role"
done
openssl rand -hex 32 > "$secrets/signing"
printf '{"active":"demo","keys":{"demo":"%s"}}' "$(openssl rand -base64 32)" > "$secrets/keyring"
chmod 0444 "$secrets"/*
test "$("${compose[@]}" config --services | sort)" = "$(printf 'app\ncollector\nmigrate')"
"${compose[@]}" create --pull never
docker run -d --name "$project-db" --network "${project}_default" --network-alias external-db --network-alias wrong-name \
  --tmpfs /var/lib/postgresql/data -e POSTGRES_DB=statusrook -e POSTGRES_PASSWORD=fixture-only \
  -v "$PWD/tests/integration/roles.sql:/docker-entrypoint-initdb.d/roles.sql:ro" \
  -v "$dir/server.key:/fixture.key:ro" -v "$secrets/db-ca.pem:/fixture.crt:ro" \
  statusrook/postgres:candidate-50350558101-1@sha256:2b038819f62e868e632646935a3aff93c3ee928b00ba66be946cd6fe0425e55e \
  bash -ec 'install -m 0600 -o postgres /fixture.key /tmp/key
    exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/fixture.crt -c ssl_key_file=/tmp/key'
for i in {1..45}; do
  if docker exec "$project-db" pg_isready -h 127.0.0.1 -U postgres -d statusrook; then break; fi
  sleep 1
done
"${compose[@]}" up --pull never --wait --wait-timeout 90
"${compose[@]}" exec -T app node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { database, connectionStringFromFile } from './packages/db/src/index.mjs'
const url = await connectionStringFromFile('APP_DB_URL_FILE')
assert.throws(()=>database(url.replace('verify-full','disable')))
const wrong = database(url.replace('@external-db/', '@wrong-name/'))
await assert.rejects(wrong.query('SELECT 1'),{code:'ERR_TLS_CERT_ALTNAME_INVALID'})
await wrong.end()
const db = database(url)
const query = async () => (await db.query('SELECT current_user, ssl, pg_backend_pid() AS pid FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]
const first = await query()
assert.equal(first.ssl,true)
assert.equal(first.current_user,'statusrook_app')
await assert.rejects(db.query('SELECT pg_terminate_backend(pg_backend_pid())'), {code:'57P01'})
assert.notEqual((await query()).pid,first.pid)
await db.end()
JS
"${compose[@]}" exec -T collector node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { database, connectionStringFromFile } from './packages/db/src/index.mjs'
const db = database(await connectionStringFromFile('COLLECTOR_DB_URL_FILE'))
assert.equal((await db.query('SELECT current_user')).rows[0].current_user,'statusrook_collector')
await assert.rejects(db.query('SELECT * FROM auth.session'),{code:'42501'})
await db.end()
JS
echo 'External PostgreSQL TLS, roles and reconnection passed'
