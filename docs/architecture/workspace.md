# Workspace build

Use Node **24.24.0** and pnpm **10.28.0**. The workspace uses TypeScript **5.9.3** and Node types **24.19.5**, pinned in the root manifest. Engine checks run during installation. pnpm rejects unsatisfied peers with automatic peer installation disabled. Declare any future peer requirements in their consumers and check the resulting lockfile.

The app repository owns one root `pnpm-lock.yaml` for `apps/*` and `packages/*`. Update it from the workspace root using the pinned pnpm version and commit changes with the manifests. The website manages its dependencies in its own repository.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm -r --if-present run typecheck
```

The app and collector copy Node from the pinned Debian Bookworm build stage into a shared, digest-pinned Chainguard `glibc-dynamic` runtime. Both services run as `65532:65532`. The [Wolfi glibc 2.44-r37 build](https://github.com/wolfi-dev/os/commit/8c79aa06f49c1509568e119f58bc5f81527803da) includes the [CP1255 and CP1258 correction](https://github.com/bminor/glibc/commit/622b721b2376ca512bcc4e671c26f1de9555d9a8) for CVE-2026-146838. Update both runtime digests together and scan the final app and collector images on Linux amd64 and arm64.

To check the separate Debian-based `foundation` targets, enable both platforms in Docker Buildx and run the following command.

```sh
bash .github/ci/foundation-images.sh
```

Each foundation container prints its build marker and exits. The test checks its platform, Node version and user with networking disabled. See the [release workflow](../../.github/WORKFLOWS.md) for the service image requirements.
