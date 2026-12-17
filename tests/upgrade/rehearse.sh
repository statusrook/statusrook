#!/usr/bin/env bash
# First-release substitute until a signed previous stable pair exists.
set -euo pipefail
project="sr-upgrade-$$"
compose=(docker compose -p "$project" -f tests/integration/compose.yml)
tmp=$(mktemp -d)
trap '"${compose[@]}" down --volumes; rm -f "$tmp/pilot.dump"; rmdir "$tmp"' EXIT
pg() { "${compose[@]}" exec -T postgres "$@"; }
image() {
  docker run --rm -i --pull never --network "${project}_default" --read-only \
    -e DELIVERY_PAUSED=true "$1" node --input-type=module - "$2" < tests/upgrade/verify.mjs
}
"${compose[@]}" up -d --wait postgres
image "$APP_IMAGE" seed
pg pg_dump -U postgres -Fc statusrook > "$tmp/pilot.dump"
image "$APP_IMAGE" upgrade
image "$COLLECTOR_IMAGE" collector
pg createdb -U postgres -O statusrook_owner restored
pg pg_restore --exit-on-error -U postgres -d restored < "$tmp/pilot.dump"
image "$APP_IMAGE" rollback
echo 'Frozen schema 11 upgrade and isolated rollback passed'
