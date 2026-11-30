#!/usr/bin/env bash
#
# Make a puzzle network live at https://resound.calebhugo.com: the entry
# puzzle and every puzzle its gates link to, from the dev database.
#
#   1. Mac: bundle the network from data/puzzles.db (scripts/puzzles.mjs
#      bundle; refuses a link to a missing puzzle).
#   2. Copy the bundle and deploy/pi/publish.py to ~/resound/ on the Pi.
#   3. Pi: publish.py replaces ~/resound/resound.db's puzzles with the bundle
#      (one transaction, logged in its publishes table) and renders the
#      webroot's puzzles/ from it (levels, manifest.json, preload.js, .gz).
#
# No service runs on the Pi and nginx is untouched: the game reads static
# files. The code deploy (deploy/deploy.sh) never touches puzzles/; this never
# touches anything else. Re-render from the Pi's database alone with:
#   ssh hugopi python3 resound/publish.py render
#
# Usage: deploy/publish.sh [--db <file>] <entry-puzzle-id>
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PI_HOST="${RESOUND_PI_HOST:-chugo@hugopi}"
WEBROOT="/var/www/resound.calebhugo.com"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)

DB_ARGS=()
if [ "${1:-}" = "--db" ]; then
  DB_ARGS=(--db "$2")
  shift 2
fi
ENTRY="${1:?usage: deploy/publish.sh [--db <file>] <entry-puzzle-id>}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "==> Bundling the network from ${ENTRY}"
node --no-warnings "$REPO/scripts/puzzles.mjs" ${DB_ARGS[@]+"${DB_ARGS[@]}"} bundle "$ENTRY" "$TMP/bundle.json"

echo "==> Copying it to ${PI_HOST}:resound/"
ssh "${SSH_OPTS[@]}" "$PI_HOST" mkdir -p resound
scp -q "${SSH_OPTS[@]}" "$TMP/bundle.json" "$REPO/deploy/pi/publish.py" "$PI_HOST:resound/"

echo "==> Publishing on the Pi"
ssh "${SSH_OPTS[@]}" "$PI_HOST" python3 resound/publish.py publish resound/bundle.json \
  --db resound/resound.db --webroot "$WEBROOT"

echo "==> Done. Live at https://resound.calebhugo.com"
