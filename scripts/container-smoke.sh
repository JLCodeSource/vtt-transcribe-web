#!/usr/bin/env bash
# Build the edge image, run it, and run the container e2e spec against it.
#   ./scripts/container-smoke.sh            # builds vtt-transcribe-web:smoke from the working tree
#   IMAGE=ghcr.io/jlcodesource/vtt-transcribe-web:edge ./scripts/container-smoke.sh   # test a published image instead
# Uses the stock Playwright image (bundled Chromium is enough here), so it also runs in CI without extra setup.
set -euo pipefail
cd "$(dirname "$0")/.."
SHA="$(git rev-parse HEAD)"
IMAGE="${IMAGE:-}"
if [[ -z "$IMAGE" ]]; then
  IMAGE=vtt-transcribe-web:smoke
  docker build -q --build-arg GIT_SHA="$SHA" -t "$IMAGE" . >/dev/null
fi
NAME=vtt-web-smoke-$$
docker network create "$NAME" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1; docker network rm "$NAME" >/dev/null 2>&1' EXIT
docker run -d --name "$NAME" --network "$NAME" "$IMAGE" >/dev/null
docker run --rm --network "$NAME" -e HOME=/tmp -e EDGE_URL="http://$NAME" -e EXPECT_SHA="${EXPECT_SHA:-$SHA}" \
  -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.65.2-jammy@sha256:8f1abdf2c107803994031a9e15192ff02442ac4a37897712e8e88b7e35a4d6c3 sh -c '[ -d node_modules ] || npm ci --silent; npx playwright test --project=container'
