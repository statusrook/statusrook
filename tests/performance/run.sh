#!/usr/bin/env bash
set -euo pipefail
case "${1:-smoke}" in
  smoke) seconds=65 ;;
  hour) seconds=3600 ;;
  day) seconds=86400 ;;
  *) echo 'Expected smoke, hour or day' >&2; exit 2 ;;
esac
tmp=$(mktemp -d)
db=''
cleanup() {
  if [[ -n "$db" ]]; then docker rm -fv "$db" >/dev/null; fi
  rm -f "$tmp/keyring" "$tmp/roles.sql"
  rmdir "$tmp"
}
trap cleanup EXIT
umask 077
password=$(openssl rand -hex 24)
sed "s/fixture-only/$password/g" tests/integration/roles.sql > "$tmp/roles.sql"
chmod 0444 "$tmp/roles.sql"
db=$(docker run -d --rm --cpus 2 --memory 1g --publish 127.0.0.1::5432 \
  -e POSTGRES_DB=statusrook -e POSTGRES_PASSWORD="$password" \
  -v "$tmp/roles.sql:/docker-entrypoint-initdb.d/roles.sql:ro" \
  statusrook/postgres:candidate-50350558101-1@sha256:2b038819f62e868e632646935a3aff93c3ee928b00ba66be946cd6fe0425e55e)
for i in {1..45}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d statusrook >/dev/null; then break; fi
  sleep 1
done
port=$(docker port "$db" 5432/tcp)
[[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ ]]
BENCH_PASSWORD="$password" node tests/performance/run.mjs "$port" "$seconds" "$tmp/keyring"
