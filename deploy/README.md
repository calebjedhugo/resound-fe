# Deploy — resound.calebhugo.com

Public build of Resound, hosted on the Pi (nginx + the existing `calebhugo`
Cloudflare Tunnel), same house pattern as the other `*.calebhugo.com` static
apps. Two independent halves, each touching only its own files:

- **The code** (`deploy/deploy.sh`): the game alone, no editor, **no puzzles**.
- **The puzzles** (`deploy/publish.sh <entry>`): a network of levels from the
  dev database (`data/puzzles.db`), stored in a database on the Pi and
  rendered to static files. No service runs on the Pi; nginx serves files.

**Live now (2026-11-29):** the July game build, with the POC network
(`poc-*`, entry `poc-threshold`) published through the puzzle pipeline (its
levels exist only in the Pi's database; the dev database doesn't have them).

- **Live:** https://resound.calebhugo.com
- **Pi web root:** `/var/www/resound.calebhugo.com/` (`puzzles/` = the publish's)
- **Pi puzzle database:** `~/resound/resound.db` (+ `publish.py`, the last `bundle.json`)
- **Dev database backup:** `~/resound/backups/puzzles.dev.db`, written by the
  LAN-only receiver `resound-backup.service` (`deploy/pi/backup_receiver.py`,
  `127.0.0.1:5011`, nginx `hugopi.resound-backup` allowing the home LAN
  only, a Pi-hole record; the installer reads the LAN's addresses on the Pi). The dev server PUTs to it: no ssh, no Touch ID.
  Install/update: `scp deploy/pi/backup_receiver.py deploy/pi/resound-backup.service
  deploy/pi/nginx-resound-backup.conf deploy/pi/install-backup-receiver.sh hugopi:/tmp/`
  then `ssh hugopi bash /tmp/install-backup-receiver.sh`. A Mac whose DNS
  falls back to the ISP may need a `<Pi's LAN address> hugopi.resound-backup`
  line in `/etc/hosts`
- **Local nginx port:** `127.0.0.1:8100` (tunnel proxies the hostname to it)
- **Tunnel:** `calebhugo` (`cloudflared-calebhugo.service`), ingress in
  `~/.cloudflared/calebhugo-tunnel.yml`

**IMPORTANT (Claude's sandbox):** both scripts reach the Pi with ssh/scp/rsync
flags, so they need `dangerouslyDisableSandbox: true` (only these scripts of
this repo). Plain `ssh hugopi <cmd>` and `scp` run outside the sandbox anyway.

## Publish puzzles (make a network live)

```bash
deploy/publish.sh <entry-puzzle-id>            # from data/puzzles.db
deploy/publish.sh --db other.db <entry-id>     # from another puzzle database
```

1. `node scripts/puzzles.mjs bundle <entry> <file>` on the Mac: the entry plus
   every puzzle reachable through gate links (`link.puzzleId`, breadth-first),
   the entry first, the rest in the dev manifest's order. Refuses a link to a
   puzzle the database doesn't have.
2. The bundle and `deploy/pi/publish.py` go to `~/resound/` on the Pi (scp).
3. `python3 resound/publish.py publish resound/bundle.json` on the Pi
   (stdlib only; the Pi's Node 18 has no sqlite):
   - in ONE transaction replaces the `puzzles` table of `~/resound/resound.db`
     and adds a `publishes` row (time, entry, ids);
   - renders the web root's `puzzles/` from the database: each `<id>.json`,
     `manifest.json` (the entry first: the game boots into it; Esc's menu
     lists the set), `preload.js` (below), each with a level-9 `.gz` beside it
     for `gzip_static` (none when gzip wouldn't shrink it). Levels first,
     then `manifest.json` and `preload.js`, and only then are the files of
     levels no longer published removed, so no page load 404s. Unchanged
     files are not rewritten (their ETags survive); writes are atomic.

Re-render the files from the Pi's database alone (nothing on the Mac):

```bash
ssh hugopi python3 resound/publish.py render
```

**`preload.js`** (written at publish time; index.html loads it first in the
head): preloads the level a page load enters (a listed `?puzzle=<id>` deep
link's, else the first) and its linked neighbors, which the boot fetches
right after the manifest (three serial round trips otherwise, after the
scripts run). The page links the manifest itself. Plain same-origin script:
the CSP runs no inline script.

`deploy/publish.test.js` runs publish.py against a temp database and web root
and checks the page preloads exactly what the boot fetches;
`scripts/puzzles.test.js` checks the bundle.

## Deploy the code (repeatable)

```bash
./deploy/deploy.sh
```

Which does:
1. `RESOUND_BUILD=game npm run build` → `dist/` (the game alone — no editor
   in the build, so the game's chunks carry nothing only the editor uses).
2. `node deploy/build-stage.mjs` → `deploy/dist-stage/` — strips `editor.html`
   and its editor-only assets if a full build has them, drops any `puzzles/`,
   and puts `<script src="/puzzles/preload.js">` first in index.html's head and
   `<link rel="preload" as="fetch">` for the manifest. Every text file gets a
   level-9 `.gz` beside it (for nginx `gzip_static`), and `.deploy-assets`
   lists the hashed assets.
3. `deploy/upload.sh deploy/dist-stage chugo@hugopi:/var/www/resound.calebhugo.com/`
   — plain rsync passes, ordered so no page ever 404s a chunk: new hashed
   assets first, then the other unhashed files, then `index.html` (and only
   then are stale unhashed files deleted). **Every pass excludes `puzzles/`**:
   the code deploy never touches the published levels. The previous deploy's
   assets stay for pages loaded before this one; only older ones are pruned
   (the server's `.deploy-assets`, recorded each deploy, says which). While
   `index.html` changes it records both builds, so a deploy that stops there
   leaves both for the next one to keep. Re-running is safe; the first deploy
   onto a root with no `.deploy-assets` prunes nothing.

A new game build needs a publish to have happened (its index.html loads
`/puzzles/preload.js`); one has.

`deploy/dist-stage/` is a build artifact (gitignored). `deploy/build.test.js`
and `deploy/upload.test.js` (in `npm test`) pin the chunking, staging and
upload order.

## Caching + compression (`deploy/nginx-resound.conf`)

- `/assets/*` (Vite's hashed names: three and each resound package have their
  own chunk, exporting by real names (`minifyInternalExports: false`), so a
  game edit renames only the game's, unless it starts or stops using one of
  a package's exports): `public, max-age=31536000, immutable` — never
  revalidated.
- Everything else (`index.html`, `puzzles/*.json`, `puzzles/preload.js`):
  `no-cache` + ETag — a 304 on every load until a deploy or publish changes
  the file.
- `gzip_static` serves the precompressed `.gz`; `gzip` (level 6) covers any
  file without one. `gzip_proxied any`: requests arrive through the tunnel.

## Updating the vhost (one-time, by hand)

The vhost is infrastructure: `deploy.sh` never touches it. After changing
`deploy/nginx-resound.conf`, install it (plain `ssh` commands, one per line).
Either order with a deploy is fine: without a `.gz` nginx gzips on the fly,
and the old vhost already denies dotfiles like `.deploy-assets`.

```bash
scp deploy/nginx-resound.conf chugo@hugopi:/tmp/resound.conf
ssh chugo@hugopi sudo cp /etc/nginx/sites-available/resound.calebhugo.com /tmp/resound.conf.bak
ssh chugo@hugopi sudo cp /tmp/resound.conf /etc/nginx/sites-available/resound.calebhugo.com
ssh chugo@hugopi sudo nginx -t
# Only if nginx -t passed:
ssh chugo@hugopi sudo systemctl reload nginx
# If it failed, put the old one back:
#   ssh chugo@hugopi sudo cp /tmp/resound.conf.bak /etc/nginx/sites-available/resound.calebhugo.com
```

Then check through Cloudflare (`?v=` skips the edge cache):

```bash
curl -sI "https://resound.calebhugo.com/?v=$(date +%s)" | grep -iE 'cache-control|etag'
# expect: cache-control: no-cache, and an etag
curl -sI -H 'Accept-Encoding: gzip' "https://resound.calebhugo.com/assets/<three-chunk>.js" \
  | grep -iE 'cache-control|content-encoding'
# expect: max-age=31536000, immutable; content-encoding: gzip (or br from the edge)
```

If `index.html` comes back `max-age=14400` instead of `no-cache`, the zone's
Cloudflare **Browser Cache TTL** (4 h by default) is overriding the origin: add
a Cache Rule for `resound.calebhugo.com` with *Browser TTL: respect origin*.
Otherwise browsers keep a stale `index.html` for up to 4 hours after a deploy.

## One-time infrastructure (already done — reference only)

```bash
# 1. Web root
ssh chugo@hugopi 'sudo mkdir -p /var/www/resound.calebhugo.com && \
  sudo chown chugo:chugo /var/www/resound.calebhugo.com'

# 2. nginx vhost (see deploy/nginx-resound.conf)
scp deploy/nginx-resound.conf chugo@hugopi:/tmp/resound.conf
ssh chugo@hugopi 'sudo mv /tmp/resound.conf /etc/nginx/sites-available/resound.calebhugo.com && \
  sudo ln -sf /etc/nginx/sites-available/resound.calebhugo.com /etc/nginx/sites-enabled/ && \
  sudo nginx -t && sudo systemctl reload nginx'

# 3. Tunnel ingress: add before the http_status:404 catch-all in
#    ~/.cloudflared/calebhugo-tunnel.yml:
#      - hostname: resound.calebhugo.com
#        service: http://127.0.0.1:8100

# 4. DNS + restart tunnel
ssh chugo@hugopi 'cloudflared tunnel route dns calebhugo resound.calebhugo.com && \
  sudo systemctl restart cloudflared-calebhugo.service'
```

## Notes

- The editor's endpoints (puzzle writes, revisions, backup status) are Vite
  dev-server middleware (`server/puzzleServer.js`) — they don't exist in a
  static production build, so dropping `editor.html` loses nothing.
- `window.__resoundDebug` is `import.meta.env.DEV`-only and is absent in the
  production bundle by design.
- CSP is game-friendly but tight (`deploy/nginx-resound.conf`): same-origin
  everything, `'wasm-unsafe-eval'` + `worker-src` for a possible AudioWorklet,
  `'unsafe-inline'` styles only. No external hosts, no script `'unsafe-eval'`.
