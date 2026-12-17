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

# A mounted example cannot activate itself. Run with networking disabled.
mount_dir=$(mktemp -d)
trap 'rm -rf "$mount_dir"' EXIT
mkdir "$mount_dir/cloud"
awk '/^```yaml/{inside=1;next} /^```/ && inside{exit} inside' docs/providers/adapters.md |
  sed 's/id: example-cloud/id: local-fixture/' > "$mount_dir/cloud/local-fixture.yaml"
chmod 0755 "$mount_dir" "$mount_dir/cloud"
chmod 0644 "$mount_dir/cloud/local-fixture.yaml"
docker run --rm --pull never --network none --read-only \
  -v "$mount_dir:/etc/statusrook/providers:ro" "$COLLECTOR_IMAGE" node --input-type=module -e '
  import assert from "node:assert/strict"
  import { runtimeCatalog } from "./apps/collector/src/catalog/local.mjs"
  const active = async env => (await runtimeCatalog(env)).providers.some(p => p.id === "local-fixture")
  assert.equal(await active({}), false)
  assert.equal(await active({STATUSROOK_LOCAL_HOSTS:"example.org,status.example.org"}), true)
'
