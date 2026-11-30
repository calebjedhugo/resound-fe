#!/usr/bin/env bash
#
# Deploy the game's code to https://resound.calebhugo.com (the puzzles are
# published separately: deploy/publish.sh <entry>; this never touches them)
#
#   1. Production build of the game alone     -> dist/
#   2. Stage it (no puzzles)                  -> deploy/dist-stage/
#   3. Upload to the Pi web root, served by nginx behind the calebhugo tunnel
#      (deploy/upload.sh: assets first, index.html last, the previous
#      deploy's assets kept for pages loaded before this one)
#
# One-time infrastructure (nginx vhost, tunnel ingress, DNS) is documented in
# deploy/README.md and only needs to run once. This script is the repeatable
# content deploy; re-running it is safe.
#
# Usage:  ./deploy/deploy.sh
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PI_HOST="chugo@hugopi"
WEBROOT="/var/www/resound.calebhugo.com/"

cd "$REPO"

echo "==> Building the game (no editor)"
RESOUND_BUILD=game npm run build

echo "==> Staging the game"
node deploy/build-stage.mjs

echo "==> Deploying to ${PI_HOST}:${WEBROOT}"
deploy/upload.sh deploy/dist-stage "${PI_HOST}:${WEBROOT}"

echo "==> Done. Live at https://resound.calebhugo.com"
