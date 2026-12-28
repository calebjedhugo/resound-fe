/**
 * The dev server's puzzles (a Vite plugin; vite.config.js mounts it): the
 * game and the editor read and write the puzzle store (server/puzzleStore.js)
 * through the URLs the static files had.
 *
 *   GET    /puzzles/manifest.json               { puzzles: [{ id, name, difficulty }] }
 *   GET    /puzzles/<id>.json                   the puzzle (404 if none)
 *   POST   /api/puzzles/<id>                    save (upsert; a new id goes last)
 *   DELETE /api/puzzles/<id>                    delete (kept as a revision)
 *   GET    /api/puzzles/<id>/revisions          [{ id, createdAt, reason, name }], newest first
 *   GET    /api/puzzles/<id>/revisions/<rev>    that revision's document
 *   POST   /api/puzzles/<id>/revisions/<rev>/restore
 *                                               make it current; answers { ok, puzzle }
 *   GET    /api/sync                            the Pi backup's status (server/backupSync.js)
 *   POST   /api/bug-reports                     write one beside the database (server/bugReports.js)
 *   GET    /api/bug-reports/<folder>/snapshot.json
 *   POST   /api/live-save                       the game being played, as last saved:
 *   GET    /api/live-save                       data/live-save.json (to stand where the player does)
 *
 * Every committed change, and every commit another process (the CLI) makes
 * to the file, schedules a backup to the Pi. The store opens when the dev
 * server starts (never for `vite build`) and closes with it; Vite restarts
 * the server when its config changes, and each start backs up once.
 */
const fs = require('fs');
const path = require('path');
const { openPuzzleStore, ID_PATTERN } = require('./puzzleStore');
const { createBackupSync } = require('./backupSync');
const { writeBugReport, readSnapshot } = require('./bugReports');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DB = path.join(ROOT, 'data/puzzles.db');
// The Pi's LAN-only receiver (deploy/pi/backup_receiver.py; no ssh, no Touch ID)
const DEFAULT_BACKUP = 'http://hugopi.resound-backup/puzzles.dev.db';
// How often the database file is checked for commits made by another process
const EXTERNAL_CHECK_MS = 5000;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(JSON.stringify(body));
}

/**
 * @param {object} [options]
 * @param {string} [options.dbFile] - default data/puzzles.db
 * @param {string|null} [options.backupTarget] - URL to PUT to or rsync destination; null: no backup
 * @param {number} [options.debounceMs]
 * @param {number} [options.retryMs]
 * @param {number} [options.externalCheckMs]
 */
function puzzleStorePlugin({
  dbFile = DEFAULT_DB,
  backupTarget = DEFAULT_BACKUP,
  debounceMs,
  retryMs,
  externalCheckMs = EXTERNAL_CHECK_MS,
} = {}) {
  let store = null;
  let backup = null;
  let externalCheck = null;

  function close() {
    clearInterval(externalCheck);
    if (backup) backup.stop();
    if (store) store.close();
    store = null;
    backup = null;
  }

  function open() {
    store = openPuzzleStore(dbFile);
    if (backupTarget) {
      backup = createBackupSync({
        store,
        target: backupTarget,
        scratchFile: path.join(path.dirname(path.resolve(dbFile)), '.backup-snapshot.db'),
        debounceMs,
        retryMs,
      });
      store.onChange(() => backup.schedule());
      let version = store.dataVersion();
      externalCheck = setInterval(() => {
        const now = store.dataVersion();
        if (now !== version) {
          version = now;
          backup.schedule();
        }
      }, externalCheckMs);
      if (externalCheck.unref) externalCheck.unref();
      backup.schedule(); // whatever changed while no server ran
    }
  }

  async function puzzlesApi(req, res, next) {
    const [route] = req.url.split('?');
    const parts = route.replace(/^\//, '').split('/');
    const [id, sub, rev, action] = parts;
    if (!id || !ID_PATTERN.test(id)) {
      send(res, 400, { error: 'Invalid puzzle id' });
      return;
    }

    if (parts.length === 1 && req.method === 'POST') {
      const puzzle = JSON.parse(await readBody(req));
      if (!puzzle || puzzle.id !== id) {
        send(res, 400, { error: 'Body id does not match URL id' });
        return;
      }
      const { changed } = store.save(puzzle);
      send(res, 200, { ok: true, id, changed });
      return;
    }
    if (parts.length === 1 && req.method === 'DELETE') {
      store.delete(id);
      send(res, 200, { ok: true, id });
      return;
    }
    if (sub !== 'revisions') {
      next();
      return;
    }
    if (parts.length === 2 && req.method === 'GET') {
      send(res, 200, { revisions: store.revisions(id) });
      return;
    }
    if (!/^\d+$/.test(rev || '')) {
      send(res, 400, { error: 'Invalid revision id' });
      return;
    }
    if (parts.length === 3 && req.method === 'GET') {
      const puzzle = store.revision(id, rev);
      if (puzzle) send(res, 200, puzzle);
      else send(res, 404, { error: `No revision ${rev} of ${id}` });
      return;
    }
    if (parts.length === 4 && action === 'restore' && req.method === 'POST') {
      if (!store.revision(id, rev)) {
        send(res, 404, { error: `No revision ${rev} of ${id}` });
        return;
      }
      send(res, 200, { ok: true, puzzle: store.restore(id, Number(rev)) });
      return;
    }
    next();
  }

  return {
    name: 'resound-puzzle-store',
    configureServer(server) {
      close(); // a restart builds a new server on this plugin's config
      open();
      if (server.httpServer) server.httpServer.once('close', close);

      server.middlewares.use('/puzzles', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        const [route] = req.url.split('?');
        if (route === '/manifest.json') {
          send(res, 200, { puzzles: store.list() });
          return;
        }
        const [, id] = route.match(/^\/([^/]+)\.json$/) || [];
        if (!id || !ID_PATTERN.test(id)) {
          next();
          return;
        }
        const puzzle = store.get(id);
        if (puzzle) send(res, 200, puzzle);
        else send(res, 404, { error: `No puzzle ${id}` });
      });

      server.middlewares.use('/api/puzzles', async (req, res, next) => {
        try {
          await puzzlesApi(req, res, next);
        } catch (err) {
          send(res, 500, { error: err.message });
        }
      });

      const reports = path.join(path.dirname(path.resolve(dbFile)), 'bug-reports');
      server.middlewares.use('/api/bug-reports', async (req, res, next) => {
        const [, folder] = req.url.match(/^\/([^/?]+)\/snapshot\.json$/) || [];
        try {
          if (req.method === 'POST') {
            const name = await writeBugReport(reports, JSON.parse(await readBody(req)), ROOT);
            send(res, 200, { ok: true, folder: name });
          } else if (req.method === 'GET' && folder) {
            const snapshot = readSnapshot(reports, folder);
            if (snapshot) send(res, 200, JSON.parse(snapshot));
            else send(res, 404, { error: `No report ${folder}` });
          } else next();
        } catch (err) {
          send(res, 500, { error: err.message });
        }
      });

      const liveSave = path.join(path.dirname(path.resolve(dbFile)), 'live-save.json');
      server.middlewares.use('/api/live-save', async (req, res, next) => {
        try {
          if (req.method === 'POST') {
            const text = await readBody(req);
            if (!JSON.parse(text).entryId) throw new Error('Not a saved game');
            fs.writeFileSync(`${liveSave}.partial`, text);
            fs.renameSync(`${liveSave}.partial`, liveSave);
            send(res, 200, { ok: true });
          } else if (req.method === 'GET') {
            if (fs.existsSync(liveSave)) {
              send(res, 200, JSON.parse(fs.readFileSync(liveSave, 'utf8')));
            } else send(res, 404, { error: 'No game saved yet' });
          } else next();
        } catch (err) {
          send(res, 500, { error: err.message });
        }
      });

      server.middlewares.use('/api/sync', (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        send(res, 200, backup ? backup.status() : { enabled: false, state: 'off' });
      });
    },
    /** For tests: the sync in flight settles. */
    backupSettled: () => (backup ? backup.settled() : Promise.resolve()),
    close,
  };
}

module.exports = { puzzleStorePlugin, DEFAULT_DB, DEFAULT_BACKUP };
