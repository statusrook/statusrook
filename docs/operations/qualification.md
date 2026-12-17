# Release qualification record

## Load and resource measurements (#86)

Use a clean checkout with the locked workspace dependencies, built application, Playwright Chromium, Node 24, Docker and OpenSSL. Run from the repository root on an awake host. Each run creates and removes an isolated PostgreSQL 17 container on a loopback port with ephemeral credentials. Keep the exit status and JSON lines alongside the commit, host architecture, runtime versions and any resource limits.

```sh
pnpm build
bash tests/performance/run.sh smoke > smoke.jsonl
bash tests/performance/run.sh hour > hour.jsonl
bash tests/performance/run.sh day > day.jsonl
```

Ten concurrent authenticated requests share a session. Each group reads all 250 monitors, then rests one second. Every 10.5 seconds one source alternates between impact and recovery through the incident reducer. One Chromium page measures time from commit acknowledgement to rendered state. The delivery worker calls an in-process webhook returning 204. Five-minute freshness updates simulate healthy sources. This excludes upstream polling, vendor delay, network delivery and the frozen catalog.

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

Peak sampled Node RSS was 371 MiB for app and driver together, excluding Chromium and PostgreSQL. The database occupied 12,236,467 bytes. This small sample cannot establish sustained sizing. The day run was stopped early at maintainer request. This PR omits the 24-hour test. Neither duration has a passing result here. Keep #86 open for the one-hour measurement, retention evidence (#64), catalog freeze (#85) and reconciliation of the duration requirement.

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

The offline tests simulate registry, signing and GitHub operations. A live rehearsal requires an authorized signed beta (#66), 100 or more approved providers and separate stable approval. Record the workflow run, rejected SHA and digest cases, and both services' anonymous version and latest pulls on amd64 and arm64. After an interruption, inspect both tag pairs and the draft. Resume from the same beta attempt and version. Matching immutable tags are skipped, conflicting tags stop writes, and existing draft candidate hashes must match. Moving tags with known prior values are restored on failure where possible. A first publication may leave a partial pair. Confirm both indexes before announcing availability.
