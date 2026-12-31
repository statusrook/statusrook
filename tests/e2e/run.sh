#!/usr/bin/env bash
# Run from the repository root with the locked workspace installed.
set -euo pipefail
exec docker run --rm --network none --shm-size=1g -e CI=true \
  -v "$PWD/node_modules:/work/node_modules:ro" \
  -v "$PWD/apps/app/src/web:/work/apps/app/src/web:ro" \
  -v "$PWD/providers:/work/providers:ro" \
  -v "$PWD/tests/e2e:/work/tests/e2e:ro" -w /work \
  mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27 \
  node node_modules/@playwright/test/cli.js test tests/e2e "$@"
