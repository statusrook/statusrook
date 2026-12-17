# Docker Hub publishing

The intended repositories are [statusrook/app](https://hub.docker.com/r/statusrook/app) and [statusrook/collector](https://hub.docker.com/r/statusrook/collector). [Docker Personal](https://www.docker.com/products/personal/) offers unlimited public repositories for eligible accounts. Budget $0 incremental registry subscription cost if the maintainer can administer the exact namespace under an eligible free plan. If the namespace is an organization, check its entitlement and owner or publisher roles before treating the cost as confirmed. Public pulls are subject to [Docker Hub limits](https://docs.docker.com/docker-hub/usage/pulls/).

Verify the signed-in namespace, plan and repository visibility in Docker Hub. An anonymous API check for each repository should return its public metadata. A missing public result leaves ownership and visibility unverified.

```sh
for service in app collector; do
  curl --fail --silent --show-error "https://hub.docker.com/v2/repositories/statusrook/$service/"
done
```

Give each GitHub publishing environment an independently revocable credential with read and write access and no delete permission. Scope it to the two repositories where supported. With an account-wide [personal access token](https://docs.docker.com/security/access-tokens/personal-access-tokens/), verify what the publisher identity can write and record any broader scope before enabling publication. Prefer an [organization access token](https://docs.docker.com/security/access-tokens/organization-access-tokens/) scoped to both repositories if the plan supports it. Set `DOCKERHUB_USERNAME` as an environment variable and `DOCKERHUB_TOKEN` as a secret. Follow the [release workflow](../../.github/WORKFLOWS.md) for branch restrictions and release gates.

Revisit [Docker-Sponsored Open Source](https://www.docker.com/community/open-source/application/) once source and both images are public and releases or dependency updates demonstrate active maintenance. The project must meet the open-source definition and have a non-commercial project model. Approval and renewal are separate from free public publishing.

## Staging release evidence

The public repositories exist under the verified project namespace. A push to `stg` with the repository variable `PUBLISH_STAGING=true` tests both services and uses the protected `docker-staging` environment to push candidates. A successful push workflow on `main` publishes beta automatically. Only the manual **Promote stable** workflow on `main` publishes version tags and latest. Use `PAUSE_BETA=true` or `PAUSE_STABLE=true` to suspend a channel. The staging tags are public on the same repositories as release tags. Docker Hub creates the tags on push. The local development images have a separate entry point and test role setup.

After an authorized staging run publishes candidates and both final tags, verify from a client with no stored Docker Hub credentials. Inspect and pull both `stg` and `stg-<commit SHA>` for each service. Check that each index includes linux/amd64 and linux/arm64 and that both tags point to the same index for that service. Add the verified workflow and anonymous pull results to [issue #20](https://github.com/statusrook/statusrook/issues/20).

Staging promotion now repeats the index check around anonymous pulls of both architectures for each final tag. The publish job logs all eight references and platform digests and attempts to restore previous moving tags on failure. Run `python3 .github/ci/test_release.py` offline to exercise the matrix. A simulated run cannot establish public availability.
