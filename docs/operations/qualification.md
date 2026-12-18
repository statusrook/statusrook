# Release qualification record

## Load and resource measurements (#86)

Use a clean checkout with the locked workspace dependencies, built application, Playwright Chromium, Node 24, Docker and OpenSSL. Run from the repository root on an awake host. Each run creates and removes an isolated PostgreSQL 17 container on a loopback port with ephemeral credentials. Keep the exit status and JSON lines alongside the commit, host architecture, runtime versions and any resource limits.

```sh
pnpm build
bash tests/performance/run.sh smoke > smoke.jsonl
bash tests/performance/run.sh hour > hour.jsonl
bash tests/performance/run.sh day > day.jsonl
```

Ten concurrent authenticated requests share a session. The load fixture explicitly raises its internal actor budgets to exercise the read path above a single production user’s quota; production defaults are verified separately by the quota tests. Each group reads all 250 monitors, then rests one second. Every 10.5 seconds one source alternates between impact and recovery through the incident reducer. One Chromium page measures time from commit acknowledgement to rendered state. The delivery worker calls an in-process webhook returning 204. Five-minute freshness updates simulate healthy sources. This excludes upstream polling, vendor delay, network delivery and the frozen catalog.

Cumulative checkpoints start at one minute and continue hourly. Require successful exit and a final record at or beyond the selected duration. Check the first hour separately. Use nearest-rank p95 below 500 ms for API reads, 5,000 ms for the UI and 30,000 ms for the first attempt. Review p99, peak memory, database growth and queue age over time. Sampled queue age includes idle periods as zero. Time to first lease measures queued deliveries even between samples.

### Preliminary sample

At 2026-12-17 03:41 UTC, revision `46e37cbda2d1bb6ffb33ddb2fc8b36c9c28d77a2`, arm64, Node 24.24.0, PostgreSQL capped at two CPUs and 1 GiB, the first 61 seconds of a day run yielded the following milliseconds.

|Measurement|Samples|p95|p99|Maximum|
|---|---:|---:|---:|---:|
|Dashboard API|570|89.0|107.0|108.7|
|Commit to UI|6|3347.2|3347.2|3347.2|
|Commit to first attempt|6|4997.4|4997.4|4997.4|
|Queued before lease|6|54.6|54.6|54.6|
|Oldest pending or leased delivery|57|0|58.5|58.5|

The preliminary run was stopped at maintainer request. Its short sample did not establish sustained sizing. The 24-hour test was waived. The replacement one-hour result follows.

### Completed one-hour Mac baseline

The run on source revision `77db4e2d589918e6acad65dc59ea9ec56db5a374` finished at **2026-12-17T23:46:27.675Z**, exited successfully and measured **3600 seconds**, with 250 simulated sources and ten readers. It used the original Debian PostgreSQL 17.12 image, capped at two CPUs and 1 GiB. The app/driver and Chromium ran natively on the shared Apple M1 Max host. [Host details and limits](mac-beta-qualification.md) and [raw checkpoints](evidence/mac-hour-2026-12-17.jsonl) accompany this record.

|Measurement|Samples|p95 ms|p99 ms|Maximum ms|
|---|---:|---:|---:|---:|
|Dashboard API|33960|64.3|84.3|271.8|
|Commit to UI|343|2873.2|3027.9|3055.8|
|Commit to first attempt|343|4735.7|4992.9|5019.3|
|Queued before lease|343|22.5|48.3|63.2|
|Oldest pending or leased delivery|3396|0|0|52|

Peak sampled Node RSS was **366 MiB**, including app and driver but excluding Chromium and PostgreSQL. Database size was **13,948,595 bytes**, growing by 1,589,248 bytes since the first-minute checkpoint. This establishes a measured Mac baseline, not validation of the proposed 2-vCPU/2-GiB reference host or production retention sizing. Simulated delivery excludes upstream and vendor latency.

The maintainer waived the 24-hour test. Retention #64 passed separately. Catalog freeze #85 remains a separate stable gate. During this run the bundled database was patched to an Alpine base. Its independent [65-second regression](evidence/mac-alpine-smoke-2026-12-17.jsonl) passed the same latency targets. The hour result remains attributed to its original source/database baseline.

## Signed content and promotion (#87, #88)

From a clean checkout of the reviewed beta SHA with the hashed CI Python requirements installed, run the offline tests and reproduce the two data files. Supply the exact stable tag in TAG and the full commit ID in SHA. Place downloaded assets outside the checkout in ASSETS.

```sh
python .github/ci/test_release.py
python .github/ci/test_qualification.py
python .github/ci/public_export.py "$SHA" > rebuilt-catalog.json
python .github/ci/public_export.py "$SHA" --version "$TAG" > rebuilt-website.json
cmp rebuilt-catalog.json "$ASSETS/catalog.json"
cmp rebuilt-website.json "$ASSETS/website.json"
for file in website.json release.json; do
  cosign verify-blob --bundle "$ASSETS/$file.sigstore.json" \
    --certificate-identity 'https://github.com/statusrook/statusrook/.github/workflows/stable.yml@refs/heads/main' \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$ASSETS/$file"
done
```

Verify the signed release manifest's SHA, version and SHA-256 entries against the downloaded assets before use. The candidate signature binds the catalog hash to the upstream CI run and attempt. Only the reviewed Markdown allowlist and approved public provider fields enter the export. Review changes to those pages for private data and vendor content even when automated checks pass. Signature bundles contain signing evidence that varies by run.

The manual **Promote stable** workflow has an optional `rehearsal=true` input. It runs the wrong-SHA, substituted-signature/evidence, conflicting-version, draft recovery and publication-boundary tests, then exercises the production `promote_pair` function against a real disposable loopback registry. Both synthetic OCI indexes contain AMD64 and ARM64 children. The drill rejects a conflicting version before changing either moving tag, interrupts after the first version tag, resumes with exactly three remaining writes, repeats without writes and anonymously pulls both services' version and latest tags on both architectures. No image is rebuilt. Its JSON Lines evidence is retained as a workflow artifact for 30 days. Registry data is temporary, the registry is bound to loopback, and the job has no registry credentials, protected environment or signing permission. Version `v0.0.0` and `latest` in that drill exist only inside the disposable registry.

```sh
python .github/ci/test_release.py
python .github/ci/test_qualification.py
python tests/release/promotion.py
gh workflow run stable.yml --ref REVIEWED_BRANCH -f version=0.0.0 -f rehearsal=true
```

Run the full registry drill on a Linux Docker host. Docker Desktop's daemon may not route the host's loopback registry; `python tests/release/promotion.py --registry-only` exercises actual registry tag operations but explicitly skips daemon pulls and records zero pulls. It is not evidence for the full Linux gate. The workflow runs the full check without that option.

On **2026-12-18**, the [manual workflow rehearsal](https://github.com/statusrook/statusrook/actions/runs/50331465170) passed on source `3dcf2f42d4d08eb9b406f671d5277615e0968fec`. Ten release-policy and thirteen qualification tests passed. The actual registry exercise completed **16 anonymous pulls**, covering both architectures, both services and both tags on the resumed and repeated runs. It rejected conflicting immutable digests, resumed after the first tag without rebuilding and repeated with zero writes. The [recorded result](evidence/promotion-2026-12-18.json) preserves the exact synthetic index digests and scope. The workflow's verification, public promotion and public installation jobs were skipped; no Docker Hub stable tags or GitHub Release were created by this rehearsal.

This rehearsal proves publication mechanics with synthetic images. Actual Docker Hub stable publication still requires an authorized signed beta (#66), 100 or more fully approved providers (#85) and stable approval (#93). The default `rehearsal=false` preserves manual version/latest publication. The stable verifier reads the catalog freeze from the selected beta commit and rejects unresolved beta-only reviews. A push to main still publishes beta only.

For an actual release, record the workflow run and both services' anonymous version and latest pulls on AMD64 and ARM64. After an interruption, inspect both tag pairs and the draft. Resume from the same beta attempt and version. Matching immutable tags are skipped, conflicting tags stop writes, and existing draft candidate hashes must match. Moving tags with known prior values are restored on failure where possible. A first publication may leave a partial pair. Confirm both indexes before announcing availability.

The first main beta run at `c6ed17121a1df04fa6da23735e37cd8d8c03647f` passed application, image scans and native installation gates but failed immediate image-signature discovery. The uploaded app signature was independently verified afterward with both Cosign 3.1.5 and 3.1.7 against the exact upstream workflow identity and issuer. Publication now retries only Cosign's exact exit-10 `no signatures found` result after upload, waiting 5, 10 and 20 seconds, then fails. Invalid signatures, identity failures and read-only stable verification never retry. All workflows explicitly select Cosign 3.1.7, including the [3.1.6 verification security fixes](https://github.com/sigstore/cosign/releases/tag/v3.1.6). A successful new main push is still required to establish published beta evidence.

## Candidate and public rebuild drills (#90, #93)

Use disposable Docker hosts with Git, Buildx, Compose, Node 24, Python 3 and OpenSSL. Independently review the revision and its build and test scripts before running them. The harness fetches the exact public Git commit without a Git credential helper, builds both runtime images with Docker layer caching disabled, checks their architecture and leaves the locally tagged images for inspection. It requires access to public package and image registries. It never pushes an image.

```sh
sha=e9c8f4509ba6afe432d16d32096e8455aa48ebc4
bash tests/release/rebuild.sh "$sha" arm64
bash tests/release/rebuild.sh "$sha" amd64
```

The local drills on 2026-12-17 UTC used the staging SHA above, before these workflow changes.

|Runtime|Public rebuild|Bundled install|External TLS and roles|Upgrade and isolated rollback|
|---|---|---|---|---|
|Native ARM64|Pass|Pass|Pass|Pass|
|AMD64 emulated on ARM64|Pass|Pass|Pass|Pass|

The first AMD64 install selected a cached ARM64 PostgreSQL image. The harness now pulls the requested platform explicitly. The complete AMD64 rerun passed. These staging results leave native signed candidate qualification open.

The drills exercise a fresh bundled install, the setup token, external PostgreSQL with certificate and hostname checks, reconnect and role isolation, migration from frozen schema 11 and restore to an isolated database. The schema rehearsal substitutes for a previous stable release until one exists. For a real upgrade repeat with an actual supported previous image pair and its backup. Record architecture, emulation, source SHA, both digest references, run links and recovery time. Keep credential files, tokens and database dumps private.

The CI acceptance matrix tests each exact candidate pair on native AMD64 and ARM64 runners. It also runs the separate encrypted restore fixture, which changes a byte and requires decryption to fail before restoring the original and checking role boundaries. The publication job verifies the signed candidate, changes the attempt number in a temporary copy, requires verification to fail and rechecks the original with the workflow identity for the channel. Run `python .github/ci/test_qualification.py` for offline policy coverage. Record the live Cosign results separately.

## Browser and documentation review (#91, #92)

On 2026-12-17 UTC, 51 tests passed with Playwright 1.63.0 in a network-isolated Linux container at revision `77db4e2`. Run `pnpm exec playwright install --with-deps chromium firefox webkit` followed by `pnpm exec playwright test tests/e2e --browser=all`. The 17 journeys per engine cover the catalog at 320, 360 and 1200 CSS pixels, onboarding and stale data, incidents and maintenance, notification rules, reports and CSV, identity bindings and the README's synthetic alert with an empty catalog.

WCAG 2.1 AA review found that keyboard users had to traverse repeated navigation (2.4.1). The skip link now focuses the current workspace. Focus indicators use the system text color. Tests check the initial Tab and Enter sequence, visible focus, body and skip-link text at 4.5:1 or better and the focus outline at 3:1 or better in light and dark modes. These samples leave other control states, 200% zoom and assistive technology review open. Verify modal focus return, status announcements and errors with a screen reader on the candidate. Record browser, OS and any remaining barriers.

The maintainer approved the requested [manual walkthrough](support.md#fresh-tester-record-for-92) on 2026-12-18 UTC. The [sign-off record](mac-beta-qualification.md#human-and-release-sign-off) distinguishes that reported acceptance from automated delivery fixtures. The standard browser routes simulate API responses and delivery. The additional [installed-instance check](../../tests/acceptance/installed.mjs) passed against the real Mac application, including fresh onboarding, all 101 providers and live authenticated writes. See [Mac qualification](mac-beta-qualification.md). It does not send external alerts.

## Public release confirmation (#93)

Keep stable publication gated on #90–92 and maintainer approval. Retain the promotion log, matching signed image indexes, four platform SBOMs, signed content and verified source archive. Immediately after publication the workflow checks the public Git tag, release notes, upload state and every asset digest via anonymous GitHub requests. If confirmation fails after publication, inspect the existing release before any further action. Never move a published version tag.

For a read-only recheck, place exactly the original release assets in `evidence/` at the repository root, verify the signatures and signed manifest as above, then run `python .github/ci/release.py check-public "$TAG" "$SHA"`. Use the full SHA and a canonical tag such as `v1.2.3`. Confirm anonymous pulls of both version and latest pairs, repeat the install with the published digests and repeat the public rebuild at that tag's SHA. Record these independently of the staging exercise.
