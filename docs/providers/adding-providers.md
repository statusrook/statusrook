# Adding and testing providers

After intentional definition or review changes, refresh and review the [catalog freeze](release-catalog.md) with `python .github/ci/catalog_freeze.py --write`. CI checks that the inventory matches the committed definitions and register.

Copy [the base JSON template](../../templates/providers/network/new-provider.json) to providers/<category>/<id>.json. Choose an immutable provider ID and matching filename. Set the name, category, homepage, exact HTTPS source endpoint, adapter, capabilities, polling limits and review metadata. The template uses the shared Statuspage adapter. See the [schema](../../providers/schema.json) and [adapter guide](adapters.md) for other formats.

For example, create providers/network/example-provider.json with id example-provider and category network. Replace every example.org URL before attempting a live check. An API returning JSON must use an adapter matching its response format. Select json with an explicit component mapping for generic component APIs. Existing configurations such as [Cloudflare](../../providers/network/cloudflare.json), [Heroku](../../providers/cloud/heroku.json) and [Zendesk](../../providers/communications/zendesk.json) demonstrate different API contracts.

## Validate and probe a file

Run from the repository root with Node 24 and the locked dependencies installed.

```sh
pnpm provider:verify --schema-only providers/network/example-provider.json
pnpm provider:verify providers/network/example-provider.json
```

The first command is offline. It rejects malformed JSON, duplicate keys, a mismatched filename/category/ID, invalid schema fields, unsafe URLs and inconsistent polling limits.

The second command validates first, then performs one request per source through the production HTTPS transport and adapter. It checks HTTP status, response limits, parsing, coverage, timestamps and record bounds. Exit status zero means every source returned valid data. Any source failure returns a nonzero exit status. Output contains provider and source IDs, adapter, time, HTTP status, result and parsed counts. It never prints response bodies or credentials.

The command has no retries. Respect source spacing, hourly limits and any returned Retry-After between invocations. Two sources sharing an origin produce a host-budget result instead of a burst. A paginated issue-tracker source requiring another page produces pagination-pending rather than claiming a complete validation.

## Add to the runtime catalog

After reviewing the configuration, add its research and beta/stable acceptance entry to [the register](candidates.csv). Keep the provider ID identical in both files. JSON files remain the authoritative collector configuration.

```sh
node tests/providers/provider-manifest.mjs --write
node tests/providers/provider-manifest.mjs --check
pnpm run test:providers
pnpm run test:providers:live
```

Commit the JSON file, register entry and refreshed manifest together. Restart the collector with the updated image to load configuration changes. Enabling monitoring selects this provider's configured sources. Tests do not enable monitoring, create database records or send notifications.

## Every-build regression checks

[verify.test.mjs](../../tests/providers/verify.test.mjs) checks the validation command with synthetic responses. [live.test.mjs](../../tests/providers/live.test.mjs) discovers providers from the runtime catalog, so adding a provider automatically adds a live test. Sources are checked sequentially with bounded requests. The live build suite allows up to three attempts for transient connection failures, with five seconds between attempts and a new 20-second timeout. The source hourly budget caps attempts further. HTTP errors, invalid payloads, certificate and network-policy failures are not retried. The single-file CLI remains a single attempt. Normal collector polling continues to enforce configured minimum spacing.

The root pnpm build command runs live checks after compilation. Application CI also runs the offline verifier tests and live suite before its Docker build/publication steps. Individual Dockerfile compilation steps remain offline to avoid repeating upstream requests for each service and architecture.

HTTP errors, transport failures, schema drift, invalid timestamps, stale response metadata and parser errors fail the live suite and block the build. The test name identifies the provider and the failure includes source-level diagnostic metadata. An upstream outage can therefore turn a build red even if the application code has not changed. Re-run only after respecting the source's backoff and request limits.

The initial run validated 100 of 101 endpoints. Fastly exposed a parser bug because RSS permits future publication dates. The corrected RSS parser defers future items until their publication time, without reporting them as current incidents. Conditional caching is disabled while items are deferred. Live tests remain blocking for actual transport, format and parsing failures.

A live poll proves current reachability and payload compatibility. Unit and integration fixtures cover lifecycle behavior that a quiet feed cannot demonstrate.
