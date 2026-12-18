# Continuous integration and releases

All workflow definitions live in [workflows](workflows). Actions use full commit pins. Third-party CLI downloads are checked against fixed SHA-256 hashes. Recheck hashes, upstream source and runner compatibility together when updating pins.

## Active checks

|Entry point|What runs|
|---|---|
|[Application](workflows/ci.yml) on PRs, pushes to stg and main, or manual dispatch|Read-only dependency, workflow, secret, license, provider, API, Compose and release policy checks. Runs workspace lint, type checking and tests as packages add them.|
|[Security rescan](workflows/rescan.yml) weekly or manually|Check source and dependencies again. Once publishing is active, rescan both platform images for each channel. Never mutate a tag.|
|[Promote stable](workflows/stable.yml) manually from main|Verify signed successful main beta evidence, rescan and promote the tested pair. No build step.|

Use the GitHub check **Application checks** on pull requests to both branches. A solo maintainer can merge their own PR when checks and review conversations are clear. Keep stg current with main. Tagged releases are immutable. Maintain version history by releasing corrections under new versions.

The [repository controls](../docs/security/repository.md) describe public and private boundaries, forked PR permissions and the solo review record.

## Before publishing images

Pull requests build both non-root runtime targets and test them against an isolated PostgreSQL 17 instance. No publisher credentials are required. Manual dispatch of **Application** runs checks only. Pushes to upstream `main` automatically publish `beta` and `beta-<full SHA>` after checks. Only a manual **Promote stable** run on `main` may create `latest` and `vX.Y.Z`.

1. The [image checks](../tests/images/compose.yml) use the exact local or pulled image references. Set `APP_IMAGE` and `COLLECTOR_IMAGE`, then run `pnpm run test:smoke` and `pnpm run test:integration`. The tests verify the pinned runtime, compiled catalog, startup, migration, secret isolation, single-use setup and collector heartbeat. The isolated stack uses fixture roles and exposes no ports.
2. The bundled PostgreSQL image is scanned on both architectures. Fresh binary analysis classifies version-only gosu advisories without blanket ignores. OS findings, unknown advisories and affected symbols block the gate. Weekly rescans repeat this check. Stable verification scans the database from the signed bundle before approval. Older Debian bundles need a new qualified beta.
3. Both channels repeat the tests on native amd64 and arm64 runners using the scanned digest pair. They exercise bundled install, external database, upgrade, rollback and encrypted restore. The public staging images are development previews.
4. Verify ownership and plan eligibility and create both public repositories. Follow the [Docker Hub publisher guide](../docs/operations/docker-hub.md) for credentials. Configure [GitHub environments](https://github.com/statusrook/statusrook/settings/environments) as follows. GitHub OIDC supplies keyless signing identity.

|Environment|Allowed branch|Purpose|
|---|---|---|
|docker-staging|stg|Candidate images, stg-SHA and stg|
|docker-beta|main|Candidate images, beta-SHA and beta|
|docker-stable|main|Manual promotion to vX.Y.Z and latest|

5. After exercising the tests, set the [repository variable](https://github.com/statusrook/statusrook/settings/variables/actions) `PUBLISH_STAGING` to `true` for staging only. Merge into stg and confirm anonymous digest readback and both architectures. Set `PUBLISH_STAGING` to `false` to pause staging. Before merging these workflows into main, provision both main-only environments with their own `DOCKERHUB_USERNAME` variable and `DOCKERHUB_TOKEN` secret. The old shared `PUBLISH_IMAGES` flag no longer applies to these workflows. Set `PAUSE_BETA=true` or `PAUSE_STABLE=true` to suspend either path independently. Missing credentials fail the corresponding publication. Keep the token out of PR, smoke and scan-only jobs.
6. Review the beta run including its exact digest pair, SBOMs, provenance, checks and signed evidence. Evidence expires after 30 days. Rerun **all** jobs together if rebuilding a failed candidate. An existing SHA tag cannot be replaced with different bytes. Use a new commit if necessary.

## Stable release

Select `rehearsal=true` on **Promote stable** to run rejection, interrupted publication and resume checks against a disposable loopback registry. That job has no publisher credentials or protected environment and does not move Docker Hub tags. The default remains `false` for actual manual version/latest publication. See [the rehearsal procedure](../docs/operations/qualification.md#signed-content-and-promotion-87-88).

The [catalog freeze](../docs/providers/release-catalog.md) is checked on every build. Actual stable verification requires resolved stable reviews from the selected beta commit; the beta-only catalog cannot satisfy that check by count alone. Cosign 3.1.7 is selected explicitly. Immediate signature discovery after upload has a bounded retry for the exact absence result; signature and identity failures remain blocking.

Wait for the **Application** push run on main to succeed. Check the beta SHA in the job summary. Open [Promote stable](https://github.com/statusrook/statusrook/actions/workflows/stable.yml), choose **Run workflow**, select `main`, and enter a numeric version such as `1.0.0`. Leave the beta SHA empty to use the main commit at dispatch. To promote an earlier tested ancestor, paste its full lower-case 40-character SHA. The workflow never resolves the moving beta tag as its source.

Both images receive `v1.0.0` and `latest` from the verified beta indexes without rebuilding. The Git tag and GitHub Release use `v1.0.0`. After publication, fresh unprivileged runners install the published pair on AMD64 and ARM64. If a post-publication check fails, the release may already be public. Inspect it before attempting recovery.

Check the [release policy](../docs/operations/README.md) and confirm the catalog has at least 100 approved entries. The verifier checks ancestry, version ordering, the originating push run, signed record, per-platform manifests and current vulnerability results. The promotion job signs the source and asset manifest plus the data-only website export and publishes a GitHub Release with a pinned image pair. The project site reads the export over public GitHub endpoints. There is no outbound private-repository dispatch.

Registry writes across images are separate operations. Before retrying a failure inspect both version tags, the release draft, the recorded previous pointers and the candidate manifest. A failed mutable tag update attempts restoration only if the tag still references the attempted digest. A first publication has no previous pointer to restore. Never overwrite a conflicting tag. Resolve partial publication with the identical signed pair or a new version. Prefer the signed digest manifest over floating tags.

## Local checks

Install Node 24 and pnpm 10.28.0. From the root, use a Python 3.12 virtual environment for the CI dependencies.

```sh
pnpm install --frozen-lockfile
python -m pip install --require-hashes -r .github/ci/requirements.txt
reuse lint
python .github/ci/contracts.py
python .github/ci/test_contracts.py
python .github/ci/test_release.py
python .github/ci/test_qualification.py
docker compose config --quiet
docker compose -f docker-compose-dev.yml config --quiet
```
