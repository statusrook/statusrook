# GitHub Actions release design

See the [qualification record](qualification.md) for load tests and the offline release rehearsal.

> This is the target release design. See [current automation and activation requirements](../../.github/WORKFLOWS.md). Main pushes publish beta after checks. Stable promotion requires a manual run on main.

## Publication policy

The public application repository builds both public Docker Hub repositories, `statusrook/app` and `statusrook/collector`. All published channels are publicly readable, including pilot builds. A tag offers no confidentiality. Keep release signing, image writes and pilot configuration restricted. Never include private material, real pilot data or credentials in image layers, caches or attestations.

For each channel promotion, test both images on a clean runner with an empty Docker credentials directory. Verify anonymous pulls, the expected platform manifests, digest and public source revision. Fail the publication check if either repository requires login. Use public visibility for an optional GHCR mirror too.

## Branch and credential policy

Use main as default, stg for integration, short branches into stg then reviewed PRs into main. Protect both with required named checks on every change, current branch status, conversation resolution and no force-push or deletion. Protect v* tags from replacement and deletion. Solo phase uses mandatory PR, documented self-review and manual dispatch. Do not require a second reviewer until one exists. Add CODEOWNERS approval for privileged files when another maintainer joins. Protect the release environment to main. [GitHub protection rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)

Default contents:read, no persisted checkout credentials. Pin actions at verified full commit SHAs and base images by digest. Fork jobs have no secrets, write tokens, privileged caches or self-hosted runners. Do not execute untrusted PR files with pull_request_target. Validate artifacts as untrusted input even after CI. Allowlist actions, review lockfile and workflow changes, restrict maintenance bot permissions and retain audit records. [Secure use](https://docs.github.com/en/actions/reference/security/secure-use)

|Trigger|Required gates|Outputs|
|---|---|---|
|PR to stg or main|Frozen install, formatting, TS, unit, provider policy, fixtures, integration, secret scan, dependency review, CodeQL or equivalent, container build smoke|Read-only results and test reports|
|push stg|Repeat checks for exact SHA, build each image once for both platforms, validate and scan candidate digests, run Compose smoke|statusrook/app and statusrook/collector tagged stg-<full-sha> and stg|
|push main|All staging gates plus full E2E, clean install, external DB, prior stable upgrade, rollback, signature and dual-arch verification|beta-<full-sha> and beta, signed candidate evidence, release export and SBOMs|
|workflow_dispatch on main|Stable verification and promotion below|vX.X.X and latest for both images, Git tag and GitHub Release|
|Scheduled rescan|Scan supported published digests and stale dependencies, open private findings when sensitive|No tag changes|

## Build and evidence

1. Build app and collector independently using Buildx for linux/amd64 and linux/arm64. Prefer standard hosted native Linux runners when available. Accept emulated build fallback and require real architecture smoke evidence before stable. Build in isolated jobs without secrets in arguments, layers or caches. Include revision, license and source OCI labels. App version comes from revision and release manifest. No stable-only source changes.
2. Push unique candidate references to Docker Hub using scoped credentials limited to those repositories where supported. Otherwise document the exact broader account scope, dedicate the publisher identity within plan terms and restrict secrets to protected publishing jobs. Pull the resulting **indexes by digest**, record child platforms, run tests against those digests, inspect SBOMs and scan final filesystem and dependency graph per architecture. No beta tag on failure. Keep candidate refs until evidence expires.
3. Produce SPDX or CycloneDX SBOM per image/platform and provenance with source SHA and build inputs. Sign indexes and attestations via Cosign keyless GitHub OIDC. Grant id-token:write only for signing, contents:write only for release/tag job, packages:write only if mirroring to GHCR. Verify exact repository, workflow identity, issuer and ref. Store verification bundles with release assets. [Docker attestations](https://docs.docker.com/build/ci/github-actions/attestations/) and [Cosign](https://docs.sigstore.dev/cosign/signing/signing_with_containers/)
4. Sign a machine-readable candidate record containing SHA, trusted workflow path and run ID/attempt, conclusion per gate, digest pair, child digests, catalog hash, supported DB range, test fixture versions, SBOM hashes, timestamps and approved exceptions with expiry. Archive at least 30 days under storage policy. Independently verify completed run through GitHub before promotion. Missing evidence requires a fresh passing beta.
5. Serialize publication per channel, cancel superseded unprivileged checks only. Before moving stg or beta verify branch head still equals candidate. Never replace an existing SHA tag with different bytes. Serialize stable workflows globally with cancel-in-progress false. Reject stale promotions and handle superseded pending dispatches explicitly.

## Stable promotion transaction

- Inputs are a strict canonical X.Y.Z with no prefix, suffix or leading zeros and a full verified beta commit SHA. Restrict dispatch to maintainer and protected main workflow. Check ancestry, successful push run in this repository for that SHA, all named gates for both images, signed evidence, acceptable security rescan, version monotonicity and absent or identical target refs. Never run code from an input ref in the privileged job.
- Resolve recorded immutable digests directly. Verify index and platform signatures/attestations and SBOM checksums. Generate changelog from previous stable tag through the chosen SHA, include breaking changes, upgrade edges, recovery guidance, known limitations, contributors and provider changes. Create draft and stage signed release manifest, checksums, offline docs, exact-source archive, provider metadata and pinned Compose bundle.
- Retag each **single source index** by digest in its own registry repository using [Buildx imagetools create](https://docs.docker.com/reference/cli/docker/buildx/imagetools/create/) without mutation. Compare returned digest byte identity after each tag. Never rebuild or annotate the index. Sign the release manifest and verify image signatures are available at stable digests. Fail on any mismatch.
- After both version tags verify, create protected Git tag vX.Y.Z pointing to verified SHA, update latest for both, repull and validate the signed pair, then publish GitHub Release. Optional GHCR mirror copies all architectures and attestations and independently verifies signatures. Report mirror state separately. Registry tags across two repositories cannot move atomically. The signed pair is canonical.
- Record previous latest pair. On partial failure keep draft private, restore mutable tags only if still pointing to the attempted digests, never overwrite conflicting version tags, and resume only identical steps. If a public version is wrong, issue a corrected version and advisory. Rehearse concurrent, expired, substituted, partial and duplicate dispatches. Keep unrelated credentials out of all jobs.

Block any critical vulnerability, exploitable high, leaked secret, unsigned artifact or failed upgrade. Other highs require a written non-exploitability assessment, owner and expiry ≤14 days. Recheck before promotion. First release with no previous stable uses a frozen pilot schema fixture and records the substitution.

### Beta rehearsal before the first stable release

With both local runtime images selected in APP_IMAGE and COLLECTOR_IMAGE, run `pnpm run test:install`, `pnpm run test:external-db`, `pnpm run test:e2e` and `pnpm run test:upgrade`. The upgrade drill uses migrations 1–11 frozen by SHA-256 in tests/upgrade/verify.mjs, creates a synthetic setting and backs up before migration. It checks the new schema with both images, restores to a separate database and verifies the frozen checksums and retained setting. Replace the fixture with the prior signed stable pair once available.

The beta publishing path verifies the signed image indexes, requires per-architecture SPDX packages and exports BuildKit SLSA provenance from each immutable index. The signed candidate covers those files. Anonymous checks pull the beta and revision tags on both architectures and compare index digests before and after pulls. Running the local tests never enables publication. Live beta verification remains pending release approval and the private pilot.
