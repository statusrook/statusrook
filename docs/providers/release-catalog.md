# Frozen provider inventory (#85)

The [machine-readable freeze](catalog-freeze.json) binds the 101 beta provider files, approval manifest, schema and candidate register by SHA-256. It records each definition's runtime digest, adapter families, quota groups and unresolved review fields. Application CI rejects inventory drift. This records the implemented inventory; it does not change beta acceptance into stable approval.

|Category|Providers|
|---|---:|
|Cloud|15|
|Collaboration|15|
|Communications|6|
|Data|11|
|Developer|16|
|Identity|6|
|ISP|4|
|Network|6|
|Observability|9|
|Payments|5|
|SaaS|8|

There are 101 unique IDs, 101 distinct endpoints and 101 distinct quota groups, with no shared groups. The configured families are Statuspage (58), Atom (25), RSS (9), and one each of Azure, Better Stack, GCP, Heroku, Instatus, OCI, Postmark, Redis RSS and Zendesk. The parser registry also has synthetic conformance coverage for families without an installed provider. Live CI checks parsing and HTTP access separately from this inventory. Fastly's future-dated feed items are deferred until publication; all 101 integrations subsequently passed live CI after that correction. The earlier [verification snapshot](verification-2026-12-17.json) remains an historical record of its initial 100 passing parsers.

Reproduce from the repository root:

```sh
node tests/providers/provider-manifest.mjs --check
node apps/collector/src/catalog/build.mjs > /tmp/statusrook-catalog.json
python .github/ci/catalog_freeze.py --check
python .github/ci/test_catalog_freeze.py
pnpm run test:providers
pnpm --filter @statusrook/collector test
pnpm run test:providers:live
```

After an intentional provider or review change, review its JSON and register row, refresh the approval hashes when definitions change, then run `python .github/ci/catalog_freeze.py --write`. Review the generated diff before committing. The stable verifier reconstructs the freeze from the selected beta's Git tree, compares the signed provider set and requires at least 100 fully resolved reviews, the four required categories and no duplicate quota groups. Editing a later checkout cannot qualify an older beta.

## Remaining stable decisions

All 101 installed rows currently say `Accepted=beta`; none is recorded as `yes`. Their unresolved fields are listed per provider in the freeze. The [candidate register](candidates.csv) still contains holds on polling review, proposed cadence and unconfirmed text-retention rights. Review scope also includes attribution and alert forwarding under the [provider policy](README.md#acceptance-record-per-provider). A working endpoint, public documentation, a manifest hash or an application-code license does not answer those questions.

To complete #85, record the applicable permission/policy evidence, accepted polling budget, retention and forwarding decisions, reviewer and review date for each included provider. Resolve restrictions or replace the provider with a qualified reserve. Update the definitions and register, then repeat conformance and live checks and refresh the freeze. Keep at least 100 independently approved integrations across the required categories. No new 24-hour beta test is required by this inventory check. The maintainer's existing beta acceptance and hardware testing remain recorded in #120.
