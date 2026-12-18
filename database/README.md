# PostgreSQL dependency remediation (#124)

The current official PostgreSQL 17 Alpine image contains BusyBox 1.38.0-r9. Alpine's 1.38.0-r13 recipe fixes CVE-2026-124747 and other subsequent BusyBox advisories, but its ARM64 package was still unavailable when this remediation was prepared. The [Dockerfile](Dockerfile) rebuilds that exact upstream recipe for both architectures rather than changing package metadata or ignoring findings.

The upstream PostgreSQL index, Alpine recipe commit and archive SHA-256 are pinned. Alpine's recipe verifies the BusyBox source/patch checksums and runs its test suites. Only three rebuilt packages enter the runtime: busybox, busybox-binsh and ssl_client. Their ephemeral build key verifies the APKs during an offline install; the private key, compiler, package cache, test interpreter and negative-control binary do not enter the runtime. The complete BusyBox source, Alpine patches/configuration, build package versions and Dockerfile accompany the image under `/usr/share/statusrook-database-source/` for GPL compliance and inspection.

PostgreSQL remains **17.12**, with its original entrypoint, libc, UID/GID **70** and data layout. This does not require a SQL migration or the cross-libc restore required for earlier Debian-to-Alpine conversions. Preserve normal backups and verify any image change against your own installation. The independent Mac manual-test instance is not changed by these qualification builds.

## Validation and publication

```sh
docker buildx build --target regression --file database/Dockerfile .
docker buildx build --load --target runtime --file database/Dockerfile --tag statusrook/postgres:local-check .
python .github/ci/test_postgres.py
```

The regression stage runs as an unprivileged user with networking disabled. A loopback FTP fixture reports a one-byte file and accepts a resume offset over 2 GiB. The patched wget must reject it before RETR/data; the original binary must reach RETR as a negative control. The server sends no exploit data. A sparse file avoids allocating gigabytes.

The separate **Qualify patched PostgreSQL** workflow builds and tests natively on AMD64 and ARM64 using the protected staging credentials. It publishes architecture candidates with SBOM/provenance, assembles one OCI index, scans both immutable children with the existing strict database gate, signs the qualified index and checks anonymous pulls. Candidate tags never move the application's beta/latest/version tags. Publication is triggered by database changes on `stg`, or manual dispatch on upstream `stg`/`main`; it cannot run on arbitrary branches or forks.

Download the `postgres-qualified-<attempt>` artifact from a passing run. `postgres.image` contains the exact public tag and index digest. Update the bundled Compose and test references to that complete value, retain the scan/run evidence, and run Application CI before merging to main. The scanner also accepts `--image <pinned-candidate>` for qualification before changing Compose. Mutable tags, other repositories and unknown/OS vulnerabilities remain rejected. A new main application push still publishes beta only; manual stable publication retains its separate workflow.
