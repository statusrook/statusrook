#!/usr/bin/env bash
set -euo pipefail

test_root="$(mktemp -d)"
export STATUSROOK_DEV_SECRETS="$test_root/secrets"
export STATUSROOK_DEV_PROJECT="statusrook-reload-$$"
export STATUSROOK_DEV_PORT="${STATUSROOK_DEV_PORT:-18080}"
app_file=apps/app/src/server.mjs
collector_file=apps/collector/src/worker.mjs
cp "$app_file" "$test_root/app.mjs"
cp "$collector_file" "$test_root/collector.mjs"
develop=(node packages/db/src/develop.mjs)
cleanup() {
  cp "$test_root/app.mjs" "$app_file"
  cp "$test_root/collector.mjs" "$collector_file"
  "${develop[@]}" down --volumes
}
trap cleanup EXIT
"${develop[@]}" up --build --detach
wait_for_log() {
  local service="$1" pattern="$2"
  for ((retry=0; retry<30; retry++)); do
    if "${develop[@]}" logs "$service" | grep -F "$pattern" >/dev/null; then return; fi
    sleep 1
  done
  echo "Timed out waiting for the $service watch process" >&2
  return 1
}
wait_for_log app 'StatusRook app listening'
wait_for_log collector 'StatusRook collector started'
curl -fsS "http://localhost:$STATUSROOK_DEV_PORT/api/v1/ready" | grep -F '{"ok":true}'
{ printf '%s\n' 'console.log("StatusRook app reload fixture")'; cat "$test_root/app.mjs"; } > "$app_file"
{ printf '%s\n' 'console.log("StatusRook collector reload fixture")'; cat "$test_root/collector.mjs"; } > "$collector_file"
wait_for_log app 'StatusRook app reload fixture'
wait_for_log collector 'StatusRook collector reload fixture'

"${develop[@]}" exec -T collector node -e '
  const fs = require("node:fs")
  for (const file of ["app_db_url", "owner_db_url", "auth_secret", "keyring", "postgres_password"]) {
    if (fs.existsSync("/run/secrets/" + file)) process.exit(1)
  }
  if (!fs.existsSync("/run/secrets/collector_db_url")) process.exit(1)
  for (const variable of ["AUTH_SECRET_FILE", "KEYRING_FILE", "APP_DB_URL_FILE", "MIGRATION_DB_URL_FILE"]) {
    if (process.env[variable]) process.exit(1)
  }
'
logs=$("${develop[@]}" logs --no-color)
for file in "$STATUSROOK_DEV_SECRETS"/*-password "$STATUSROOK_DEV_SECRETS"/auth-secret; do
  if [[ "$logs" == *"$(cat "$file")"* ]]; then
    echo 'A fixture secret was logged' >&2
    exit 1
  fi
done
echo 'Both watch processes reloaded with separate database and application secrets'
