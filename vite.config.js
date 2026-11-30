import { defineConfig } from 'vite';
import jsconfigPaths from 'vite-jsconfig-paths';
import { puzzleStorePlugin } from './server/puzzleServer';

// The puzzles live in a SQLite database (data/puzzles.db), served at the URLs
// the static files had (/puzzles/manifest.json, /puzzles/<id>.json) and
// written by the editor through /api/puzzles; each change is backed up to the
// Pi. See server/puzzleServer.js.

// Cross-origin isolation for local serving only (dev + `vite preview`): it
// raises performance.now() from Chrome's 100 µs to 5 µs resolution, which the
// dev frame profiler (core/FrameProfiler) needs to time sub-0.1 ms calls.
// Safe because the app loads nothing cross-origin.
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [jsconfigPaths(), puzzleStorePlugin()],
  preview: { headers: ISOLATION_HEADERS },
  server: {
    headers: ISOLATION_HEADERS,
    // Honor an externally assigned port (tooling that can't use 5173);
    // defaults to Vite's standard 5173 otherwise
    port: Number(process.env.PORT) || 5173,
    watch: {
      // The puzzle database changes on every editor autosave; a watched
      // change could full-reload every open tab (closing editor modals
      // mid-edit, ejecting game sessions to the menu). Puzzles are fetch()ed
      // at runtime, so no reload is ever needed.
      ignored: ['**/data/**'],
    },
  },
  build: {
    // Ship stylesheets byte-for-byte: esbuild's CSS minifier rewrites colours
    // (rgba(255, 255, 255, 0.5) -> #ffffff80 is alpha 0.502, not 0.5) for
    // under 0.2 kB gzip saved
    cssMinify: false,
    // The <link rel="modulepreload"> tags stay; the polyfill for browsers
    // without them goes. It runs only once the whole static graph has loaded
    // (it is part of it), so with no dynamic import in production it could
    // only re-fetch chunks already fetched (and watch every DOM mutation)
    modulePreload: { polyfill: false },
    rollupOptions: {
      // RESOUND_BUILD=game (deploy/deploy.sh) builds the game alone: the POC
      // ships no editor, and with none in the build the game's chunks carry
      // nothing only the editor uses (2.8 kB gzip, mostly three) and an
      // editor edit can't rename them
      input:
        process.env.RESOUND_BUILD === 'game'
          ? { main: 'index.html' }
          : { main: 'index.html', editor: 'editor.html' },
      output: {
        // Each dependency gets a chunk of its own, so its hashed file name
        // changes only when that package does, or when the code importing it
        // starts or stops using one of its exports (the chunk carries only
        // the exports used, and lists them; no setting avoids that): a game
        // edit (a constants.js tuning, say) no longer renames the chunk three
        // lives in, and a returning player keeps three cached. three's core
        // only — addons ride with the entry that uses them (OrbitControls is
        // editor-only). The resound packages are matched by name: today they
        // are file: links that resolve outside node_modules.
        manualChunks(id) {
          if (id.includes('/node_modules/three/build/')) return 'three';
          const [, resoundPackage] = id.match(/\/(resound-(?:notation|sound))\//) || [];
          return resoundPackage;
        },
        // A chunk exports each binding under its own name, not a mangled
        // one. Rollup deals mangled names out in the order the importing
        // code first uses each export, so an edit that only moved a use (an
        // early module starting on a Matrix4 a later one already used)
        // renamed the three chunk with its code byte-identical. Costs ~0.1 kB
        // gzip on three, ~0.2 kB on the game's entry
        minifyInternalExports: false,
      },
    },
  },
});
