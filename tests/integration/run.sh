#!/usr/bin/env bash
set -euo pipefail
project="statusrook-storage-$$"
compose=(docker compose --project-name "$project" --file tests/integration/compose.yml)
trap '"${compose[@]}" down --volumes' EXIT
"${compose[@]}" build tests
"${compose[@]}" up --abort-on-container-exit --exit-code-from tests
node tests/integration/restore.mjs
