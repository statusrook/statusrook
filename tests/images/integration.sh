#!/usr/bin/env bash
set -euo pipefail
FIXTURES=$(mktemp -d)
export FIXTURES
compose=(docker compose -p "statusrook-images-$$" -f tests/images/compose.yml)
cleanup() {
  "${compose[@]}" down --volumes
  rm -f "$FIXTURES"/{app,collector,owner,signing}
  rmdir "$FIXTURES"
}
trap cleanup EXIT
for role in owner app collector; do
  printf 'postgresql://statusrook_%s:fixture-only@postgres/statusrook' "$role" > "$FIXTURES/$role"
done
openssl rand -hex 32 > "$FIXTURES/signing"
chmod 0444 "$FIXTURES"/*
"${compose[@]}" up --wait --wait-timeout 90 || { "${compose[@]}" logs; exit 1; }
"${compose[@]}" exec -T app node --input-type=module < tests/images/verify.mjs
"${compose[@]}" exec -T collector node -e '
  const assert = require("node:assert/strict")
  assert.deepEqual(require("node:fs").readdirSync("/run/secrets"), ["collector"])
'
"${compose[@]}" run --rm --no-deps migrate | grep -F 'Applied 0 migration(s).'
