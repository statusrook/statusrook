#!/usr/bin/env bash
# Only run a reviewed public revision on a disposable Docker host.
set -euo pipefail
sha=${1:?Supply the full reviewed revision}
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
arch=${2:-$(uname -m)}
case "$arch" in
  x86_64|amd64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "Expected amd64 or arm64" >&2; exit 2 ;;
esac
export DOCKER_DEFAULT_PLATFORM="linux/$arch"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
git init -q "$dir"
cd "$dir"
git -c credential.helper= fetch --depth=1 https://github.com/statusrook/statusrook.git "$sha"
git checkout -q --detach FETCH_HEAD
test "$(git rev-parse HEAD)" = "$sha"
export APP_IMAGE="statusrook/app:rebuild-$sha-$arch" COLLECTOR_IMAGE="statusrook/collector:rebuild-$sha-$arch"
for service in app collector; do
  docker buildx build --platform "$DOCKER_DEFAULT_PLATFORM" --no-cache --load --target runtime --build-arg "STATUSROOK_REVISION=$sha" \
    --tag "statusrook/$service:rebuild-$sha-$arch" --file "apps/$service/Dockerfile" .
  test "$(docker image inspect --format '{{.Architecture}}' "statusrook/$service:rebuild-$sha-$arch")" = "$arch"
done
# Compose's missing policy can find a different platform under the same index.
postgres=$(awk '$1 == "image:" && ($2 ~ /^postgres:/ || index($2,"statusrook/postgres:") == 1) {print $2}' docker-compose.yml)
[[ "$postgres" =~ ^(postgres:17-(bookworm|alpine)|statusrook/postgres:candidate-[0-9]+-[0-9]+)@sha256:[0-9a-f]{64}$ ]]
docker pull --platform "$DOCKER_DEFAULT_PLATFORM" "$postgres"
bash tests/images/smoke.sh
bash tests/images/first-run.sh
bash tests/images/external-db.sh
bash tests/upgrade/rehearse.sh
echo "Public source rebuild and installation drills passed at $sha for $arch (host $(uname -m))"
