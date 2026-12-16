#!/usr/bin/env bash
set -euo pipefail
for image in "${APP_IMAGE:?}" "${COLLECTOR_IMAGE:?}"; do
  docker run --rm --pull never --network none --read-only "$image" node -e '
    const assert = require("node:assert/strict")
    assert.notEqual(process.getuid(), 0)
    assert.equal(process.versions.node,process.argv[1])
  ' "$(cat .nvmrc)"
done
docker run --rm --pull never --network none --read-only "$APP_IMAGE" node --input-type=module -e '
  await import("./apps/app/src/api/server.mjs")
  await import("./apps/app/src/cli/host.mjs")
'
docker run --rm --pull never --network none --read-only "$COLLECTOR_IMAGE" node --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync, existsSync } from "node:fs"
  import { build } from "./apps/collector/src/catalog/build.mjs"
  assert.equal(existsSync("apps/app"),false)
  assert.deepEqual(await build(),JSON.parse(readFileSync("catalog.json")))
'
