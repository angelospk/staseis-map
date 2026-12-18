#!/usr/bin/env bash
# Films the end-to-end scenarios (tests/e2e) for a person to watch: one MP4 per test in e2e-video/.
# `bun run e2e:video` (all) or `npm run e2e:video -- -g "Πιθανό"` (the tests whose title matches).
# Expects a fresh build (bun run e2e:video builds first).
set -uo pipefail
cd "$(dirname "$0")/.."
rm -rf test-results e2e-video
E2E_VIDEO=1 bunx playwright test --workers=1 "$@"
status=$?
mkdir -p e2e-video
for webm in test-results/*/video.webm; do
  [ -e "$webm" ] || continue
  name=$(basename "$(dirname "$webm")" | LC_ALL=C tr -c "A-Za-z0-9-" "-" | tr -s "-" | sed "s/-$//")
  ffmpeg -loglevel error -y -i "$webm" -c:v libx264 -pix_fmt yuv420p -movflags +faststart "e2e-video/$name.mp4"
  echo "$PWD/e2e-video/$name.mp4"
done
exit $status
