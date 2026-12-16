#!/usr/bin/env bash
set -euo pipefail
umask 077
dir=$(mktemp -d "${TMPDIR:-/tmp}/statusrook-first.XXXXXXXX")
cp docker-compose.yml init-roles.sql init-secrets.mjs "$dir/"
cp .env.example "$dir/.env"
cd "$dir"
chmod 0644 init-roles.sql
DOCKER_HOST="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
export DOCKER_HOST
export DOCKER_CONFIG="$dir/anonymous"
mkdir "$DOCKER_CONFIG" secrets secrets/production
export APP_PORT=0 COMPOSE_PROJECT_NAME="statusrook-first-$$"
compose() { if command -v docker-compose >/dev/null; then docker-compose --env-file .env "$@"; else docker compose --env-file .env "$@"; fi; }
trap 'compose down --volumes; rm -rf "$dir"' EXIT
compose config --quiet
compose pull --policy missing
image=$(compose config --format json | python3 -c 'import json,sys;print(json.load(sys.stdin)["services"]["app"]["image"])')
docker run -i --rm --pull never --network none --read-only --user 0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE \
  -v "$dir/secrets/production:/output" "$image" node --input-type=module - < init-secrets.mjs
compose up --no-build --pull never --wait --wait-timeout 120 || {
  compose logs migrate
  exit 1
}
test "$(compose ps --services --status running | sort)" = "$(printf 'app\ncollector\npostgres')"
test "$(compose ps -a --services --status exited)" = migrate
test "$(docker inspect --format '{{.State.ExitCode}}' "$(compose ps -aq migrate)")" = 0
test "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$(compose ps -q postgres)")" = 0
compose exec -T app node apps/app/src/cli/host.mjs setup-token | grep -Eq '^[A-Za-z0-9_-]{40,}$'
echo 'Anonymous first run passed'
