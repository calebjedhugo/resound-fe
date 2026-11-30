#!/usr/bin/env node
/**
 * Stage the production build of the game for resound.calebhugo.com.
 *
 * Takes the Vite build in `dist/` and produces `deploy/dist-stage/` — the
 * game alone, with NO puzzles: the levels are published separately
 * (deploy/publish.sh renders the webroot's `puzzles/` from the Pi's puzzle
 * database), and deploy/upload.sh never touches `puzzles/`.
 *
 *   - editor.html + its editor-only assets are dropped from a full build
 *     (deploy.sh builds the game alone, RESOUND_BUILD=game; the editor's
 *     APIs are dev-server middleware that don't exist in production anyway).
 *   - `puzzles/` is dropped if the build has one (anything left in public/).
 *   - index.html preloads the JSON the boot fetches: a link to the manifest
 *     (every boot fetches it), and first in the head `/puzzles/preload.js`,
 *     a plain script the publish writes, which links the level the page load
 *     enters (a listed ?puzzle=<id> deep link's, else the first) and its
 *     neighbors. Plain, so its links are in before the game's script runs;
 *     first, so no stylesheet holds it back; same-origin, as the CSP
 *     (nginx-resound.conf) requires.
 *   - every text file gets a level-9 `.gz` beside it for nginx's gzip_static
 *     (deploy/nginx-resound.conf); `.deploy-assets` lists the hashed assets
 *     for deploy/upload.sh's prune.
 *
 * Run after `vite build`; see deploy/deploy.sh.
 *
 * Usage: node deploy/build-stage.mjs [dist] [out]   (defaults: dist/, deploy/dist-stage/)
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.resolve(process.argv[2] || path.join(ROOT, 'dist'));
const OUT = path.resolve(process.argv[3] || path.join(__dirname, 'dist-stage'));

// What gzip helps (nginx-resound.conf compresses the same types)
const COMPRESSIBLE = /\.(html|js|css|json|svg|wasm)$/;

if (!fs.existsSync(DIST)) {
  console.error(`No build found at ${DIST}. Run \`npm run build\` first.`);
  process.exit(1);
}

// Fresh staging dir every run.
fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(DIST, OUT, { recursive: true });

// 1. Drop the editor entry point and its editor-only assets. The shared
//    chunks (three, the resound packages, SongMatcher) are the game's too,
//    so leave them alone.
fs.rmSync(path.join(OUT, 'editor.html'), { force: true });
const assetsDir = path.join(OUT, 'assets');
if (fs.existsSync(assetsDir)) {
  for (const f of fs.readdirSync(assetsDir)) {
    if (/^editor-.*\.(js|css)$/.test(f)) fs.rmSync(path.join(assetsDir, f));
  }
}

// 2. No puzzles: the publish owns the webroot's puzzles/.
fs.rmSync(path.join(OUT, 'puzzles'), { recursive: true, force: true });

// 3. Preload the JSON the game fetches as it boots: the manifest, then the
//    level it enters, then that level's linked neighbors (PortalManager loads
//    them live at once). Three revalidations in a row once the scripts have
//    run; from the page, one round trip alongside the scripts. crossorigin
//    (anonymous) matches fetch()'s defaults, so the game's own requests take
//    the preloaded responses. The level's chain comes from the published
//    /puzzles/preload.js (deploy/pi/publish.py), read from the query string
//    (a preload the boot never fetches is a console warning).
const indexPath = path.join(OUT, 'index.html');
fs.writeFileSync(
  indexPath,
  fs
    .readFileSync(indexPath, 'utf8')
    .replace(/^( *)<(script|link)\b/m, `$1<script src="/puzzles/preload.js"></script>\n$&`)
    .replace(
      '  </head>',
      '    <link rel="preload" href="/puzzles/manifest.json" as="fetch" crossorigin>\n  </head>'
    )
);

// 4. Precompress once at level 9, so nginx never compresses at the origin
//    (gzip_static serves the .gz to clients that accept gzip). A file gzip
//    wouldn't shrink keeps no .gz.
for (const f of fs.readdirSync(OUT, { recursive: true })) {
  const file = path.join(OUT, f);
  if (COMPRESSIBLE.test(f)) {
    const bytes = fs.readFileSync(file);
    const gz = zlib.gzipSync(bytes, { level: 9 });
    if (gz.length < bytes.length) fs.writeFileSync(`${file}.gz`, gz);
  }
}

// 5. List the hashed assets (precompressed copies included). upload.sh
//    records the list on the server, and the NEXT deploy keeps every file in
//    it: a page loaded just before that deploy still finds its chunks.
fs.writeFileSync(
  path.join(OUT, '.deploy-assets'),
  `${fs.readdirSync(assetsDir).sort().join('\n')}\n`
);

console.log(`Staged the game at ${OUT} (puzzles are published with deploy/publish.sh)`);
