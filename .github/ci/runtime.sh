#!/usr/bin/env bash
set -euo pipefail
# Only complete services may enter the release pipeline.
runtime=0
for service in app collector; do
  if grep -Eiq '^[[:space:]]*FROM[[:space:]].*[[:space:]]AS[[:space:]]+runtime[[:space:]]*$' "apps/$service/Dockerfile"; then
    runtime=$((runtime+1))
  fi
done
if (( runtime == 0 )); then
  if [[ ${PUBLISH_RUNTIME:-} == true ]]; then
    echo "::error::Publishing requested without runnable services"
    exit 1
  fi
  bash .github/ci/foundation-images.sh
  echo "runtime=false" >> "$GITHUB_OUTPUT"
  exit 0
fi
if (( runtime != 2 )); then
  echo "::error::Both app and collector must be buildable together"
  exit 1
fi
for service in app collector; do
  docker buildx build --load --target runtime --tag "statusrook/$service:check" --file "apps/$service/Dockerfile" .
done
export APP_IMAGE=statusrook/app:check COLLECTOR_IMAGE=statusrook/collector:check
pnpm run test:integration
pnpm run test:smoke
pnpm run test:external-db
if [[ $GITHUB_REF == refs/heads/main || ${GITHUB_BASE_REF:-} == main ]]; then
  bash tests/e2e/run.sh --reporter=line
  for suite in install upgrade; do
    pnpm run "test:$suite"
  done
fi
echo "runtime=true" >> "$GITHUB_OUTPUT"
