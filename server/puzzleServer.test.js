/**
 * The dev server's puzzles (server/puzzleServer.js, mounted by
 * vite.config.js): the game's and the editor's URLs answered from a real
 * SQLite file in a temp directory, driven through the plugin's middleware
 * with bare request/response objects (a connect-style router stands in for
 * Vite's). The Pi backup is real rsync, to a local path standing in for the
 * Pi (a missing directory is the Pi being unreachable), or a real HTTP PUT to
 * a local stand-in for the Pi's receiver.
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { DatabaseSync } from 'node:sqlite';
import { puzzleStorePlugin } from './puzzleServer';
import { openPuzzleStore } from './puzzleStore';
import viteConfig from '../vite.config';

jest.mock('vite', () => ({ defineConfig: (config) => config }));
jest.mock('vite-jsconfig-paths', () => () => ({ name: 'vite-jsconfig-paths' }));

/** Mount a plugin as Vite would; returns `request(method, url, body)`. */
function mount(plugin) {
  const stack = [];
  plugin.configureServer({ middlewares: { use: (prefix, fn) => stack.push({ prefix, fn }) } });
  return (method, url, body) =>
    new Promise((resolve, reject) => {
      const respond = (i) => {
        const layer = stack.slice(i).find(({ prefix }) => url.startsWith(prefix));
        if (!layer) {
          resolve({ status: 404, body: null, passedOn: true });
          return;
        }
        const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
        req.method = method;
        req.url = url.slice(layer.prefix.length) || '/';
        const headers = {};
        const res = {
          statusCode: 200,
          setHeader: (name, value) => {
            headers[name.toLowerCase()] = value;
          },
          end: (text) => resolve({ status: res.statusCode, body: JSON.parse(text), headers }),
        };
        Promise.resolve(layer.fn(req, res, () => respond(stack.indexOf(layer) + 1))).catch(reject);
      };
      respond(0);
    });
}

const puzzle = (id, fields = {}) => ({ id, name: id, difficulty: 1, entities: [], ...fields });
/** Poll `read` until `done(value)` (default: truthy); resolves the value. */
const waitFor = async (read, done = Boolean, ms = 3000) => {
  const since = Date.now();
  for (;;) {
    const result = await read();
    if (done(result)) return result;
    if (Date.now() - since > ms) throw new Error('timed out waiting');
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
};

let tmp;
let dbFile;
let plugins;

function start(options = {}) {
  const plugin = puzzleStorePlugin({ dbFile, backupTarget: null, ...options });
  plugins.push(plugin);
  return { plugin, request: mount(plugin) };
}

/**
 * Each describe's own hooks (inside it, so its afterEach runs before the
 * global one that runs the fake timers): a temp directory, real timers.
 */
function withTempServer() {
  beforeEach(() => {
    jest.useRealTimers(); // fs, sqlite and rsync need the real event loop
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resound-server-'));
    dbFile = path.join(tmp, 'data/puzzles.db');
    plugins = [];
  });

  afterEach(async () => {
    for (const plugin of plugins) {
      await plugin.backupSettled();
      plugin.close();
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    jest.useFakeTimers();
  });
}

describe('The game and editor URLs', () => {
  withTempServer();
  let request;
  const save = (json) => request('POST', `/api/puzzles/${json.id}`, json);

  beforeEach(() => {
    ({ request } = start());
  });

  it('serves the manifest and each puzzle in the shapes the files had', async () => {
    await save(puzzle('meadow', { name: 'Meadow', difficulty: 2, tempo: 90 }));
    await save(puzzle('cavern'));

    expect((await request('GET', '/puzzles/manifest.json')).body).toEqual({
      puzzles: [
        { id: 'meadow', name: 'Meadow', difficulty: 2 },
        { id: 'cavern', name: 'cavern', difficulty: 1 },
      ],
    });
    const level = await request('GET', '/puzzles/meadow.json?v=3');
    expect(level.body).toEqual(puzzle('meadow', { name: 'Meadow', difficulty: 2, tempo: 90 }));
    expect(level.headers).toMatchObject({
      'content-type': 'application/json',
      'cache-control': 'no-cache',
    });
  });

  it('answers 404 for a puzzle it does not have, and leaves other paths to Vite', async () => {
    expect((await request('GET', '/puzzles/nowhere.json')).status).toBe(404);
    expect(await request('GET', '/puzzles/schema.md')).toMatchObject({ passedOn: true });
    expect(await request('GET', '/src/main.js')).toMatchObject({ passedOn: true });
  });

  it('saves: an edit replaces the puzzle, a new id joins the end of the manifest', async () => {
    expect((await save(puzzle('meadow'))).body).toEqual({ ok: true, id: 'meadow', changed: true });
    expect((await save(puzzle('meadow'))).body).toEqual({
      ok: true,
      id: 'meadow',
      changed: false,
    });
    await save(puzzle('cavern'));
    await save(puzzle('meadow', { tempo: 70 }));

    expect((await request('GET', '/puzzles/meadow.json')).body.tempo).toBe(70);
    const { puzzles } = (await request('GET', '/puzzles/manifest.json')).body;
    expect(puzzles.map(({ id }) => id)).toEqual(['meadow', 'cavern']);
  });

  it('refuses a bad id, or a body for another puzzle', async () => {
    expect((await request('POST', '/api/puzzles/bad%20id', puzzle('x'))).status).toBe(400);
    expect((await request('POST', '/api/puzzles/meadow', puzzle('cavern'))).status).toBe(400);
    expect((await request('GET', '/puzzles/manifest.json')).body).toEqual({ puzzles: [] });
  });

  it('deletes a puzzle from the manifest, keeping it as a revision', async () => {
    await save(puzzle('meadow'));

    expect((await request('DELETE', '/api/puzzles/meadow')).body).toEqual({
      ok: true,
      id: 'meadow',
    });
    expect((await request('GET', '/puzzles/manifest.json')).body).toEqual({ puzzles: [] });
    expect((await request('GET', '/api/puzzles/meadow/revisions')).body.revisions).toEqual([
      expect.objectContaining({ reason: 'delete', name: 'meadow' }),
    ]);
  });

  it('lists revisions, serves one, and restores one', async () => {
    await save(puzzle('meadow', { v: 1 }));
    await save(puzzle('meadow', { v: 2 }));
    const { revisions } = (await request('GET', '/api/puzzles/meadow/revisions')).body;
    const [{ id: rev }] = revisions;

    expect(revisions).toEqual([
      { id: rev, createdAt: expect.any(Number), reason: 'save', name: 'meadow' },
    ]);
    expect((await request('GET', `/api/puzzles/meadow/revisions/${rev}`)).body).toEqual(
      puzzle('meadow', { v: 1 })
    );
    expect((await request('POST', `/api/puzzles/meadow/revisions/${rev}/restore`)).body).toEqual({
      ok: true,
      puzzle: puzzle('meadow', { v: 1 }),
    });
    expect((await request('GET', '/puzzles/meadow.json')).body.v).toBe(1);
    const after = (await request('GET', '/api/puzzles/meadow/revisions')).body.revisions;
    expect(after.map((r) => r.reason)).toEqual(['restore', 'save']);
  });

  it('answers 404 for a revision that does not exist', async () => {
    await save(puzzle('meadow'));

    expect((await request('GET', '/api/puzzles/meadow/revisions/99')).status).toBe(404);
    expect((await request('POST', '/api/puzzles/meadow/revisions/99/restore')).status).toBe(404);
    expect((await request('GET', '/puzzles/meadow.json')).body).toEqual(puzzle('meadow'));
  });

  it('reports no backup when it has no target', async () => {
    expect((await request('GET', '/api/sync')).body).toEqual({ enabled: false, state: 'off' });
  });
});

describe('The backup to the Pi', () => {
  withTempServer();
  const FAST = { debounceMs: 30, retryMs: 150, externalCheckMs: 30 };
  let backupDir;
  let backupFile;

  /** The puzzle ids in the backup copy, or null if there is none yet. */
  function backedUp() {
    if (!fs.existsSync(backupFile)) return null;
    const copy = new DatabaseSync(backupFile);
    const ids = copy
      .prepare('SELECT id FROM puzzles ORDER BY position')
      .all()
      .map(({ id }) => id);
    copy.close();
    return ids;
  }

  beforeEach(() => {
    backupDir = path.join(tmp, 'pi/resound/backups');
    backupFile = path.join(backupDir, 'puzzles.dev.db');
  });

  it('copies the database there after a save, a burst of saves at once', async () => {
    fs.mkdirSync(backupDir, { recursive: true });
    const { request } = start({ ...FAST, backupTarget: backupFile });

    await request('POST', '/api/puzzles/meadow', puzzle('meadow'));
    await request('POST', '/api/puzzles/cavern', puzzle('cavern'));

    await waitFor(backedUp, (ids) => ids && ids.length === 2);
    expect(backedUp()).toEqual(['meadow', 'cavern']);
    const status = (await request('GET', '/api/sync')).body;
    expect(status).toMatchObject({ enabled: true, state: 'ok', error: null, failure: 0 });
    expect(status.lastSuccessAt).toEqual(expect.any(Number));
  });

  it('backs up once as the server starts, and after a commit another process makes', async () => {
    fs.mkdirSync(backupDir, { recursive: true });
    const { request } = start({ ...FAST, backupTarget: backupFile });
    await waitFor(backedUp);
    expect(backedUp()).toEqual([]);

    const cli = openPuzzleStore(dbFile);
    cli.save(puzzle('from-the-cli'));
    cli.close();

    await waitFor(backedUp, (ids) => ids && ids.length === 1);
    expect((await request('GET', '/puzzles/from-the-cli.json')).body).toEqual(
      puzzle('from-the-cli')
    );
  });

  it('reports a failure, retries on its own, and clears once a sync succeeds', async () => {
    const { request } = start({ ...FAST, backupTarget: backupFile }); // no such directory yet
    const sync = async () => (await request('GET', '/api/sync')).body;
    await request('POST', '/api/puzzles/meadow', puzzle('meadow'));

    const failed = await waitFor(sync, (status) => status.state === 'failed');
    expect(failed).toMatchObject({ failure: 1, error: expect.stringMatching(/rsync failed/) });

    fs.mkdirSync(backupDir, { recursive: true }); // the Pi is back
    const cleared = await waitFor(sync, (status) => status.state === 'ok');
    expect(cleared).toMatchObject({ error: null, failure: 1 });
    expect(backedUp()).toEqual(['meadow']);
  });

  it('PUTs the snapshot to an http receiver with its checksum, and reports its refusals', async () => {
    // A stand-in for deploy/pi/backup_receiver.py: stores the body, or refuses
    let refuse = false;
    const receiver = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const sha = crypto.createHash('sha256').update(body).digest('hex');
        if (refuse || req.method !== 'PUT' || req.headers['x-content-sha256'] !== sha) {
          res.writeHead(422);
          res.end('{"error": "no"}');
          return;
        }
        fs.mkdirSync(backupDir, { recursive: true });
        fs.writeFileSync(backupFile, body);
        res.writeHead(200);
        res.end('{"ok": true}');
      });
    });
    await new Promise((resolve) => {
      receiver.listen(0, '127.0.0.1', resolve);
    });
    try {
      const url = `http://127.0.0.1:${receiver.address().port}/puzzles.dev.db`;
      const { request } = start({ ...FAST, backupTarget: url });
      const sync = async () => (await request('GET', '/api/sync')).body;

      await request('POST', '/api/puzzles/meadow', puzzle('meadow'));
      await waitFor(backedUp, (ids) => ids && ids.length === 1);
      expect(backedUp()).toEqual(['meadow']);
      expect(await waitFor(sync, (s) => s.state === 'ok')).toMatchObject({ target: url });

      refuse = true;
      await request('POST', '/api/puzzles/cavern', puzzle('cavern'));
      const failed = await waitFor(sync, (s) => s.state === 'failed');
      expect(failed.error).toMatch(/upload failed: HTTP 422/);
      refuse = false; // retried on its own
      await waitFor(backedUp, (ids) => ids && ids.length === 2);
    } finally {
      await new Promise((resolve) => {
        receiver.close(resolve);
      });
    }
  });

  it('counts a new failure only after a success', async () => {
    const { plugin, request } = start({ ...FAST, retryMs: 60000, backupTarget: backupFile });
    const save = async (id) => {
      await request('POST', `/api/puzzles/${id}`, puzzle(id));
      await new Promise((resolve) => {
        setTimeout(resolve, 60);
      });
      await plugin.backupSettled();
      return (await request('GET', '/api/sync')).body;
    };

    expect(await save('a')).toMatchObject({ state: 'failed', failure: 1 });
    expect(await save('b')).toMatchObject({ state: 'failed', failure: 1 }); // the same episode
    fs.mkdirSync(backupDir, { recursive: true });
    expect(await save('c')).toMatchObject({ state: 'ok', failure: 1 });
    fs.rmSync(backupDir, { recursive: true });
    expect(await save('d')).toMatchObject({ state: 'failed', failure: 2 });
  });
});

describe('vite.config.js', () => {
  it('serves the puzzles from the store, and the watcher ignores the database', () => {
    expect(viteConfig.plugins.map((p) => p.name)).toContain('resound-puzzle-store');
    expect(viteConfig.server.watch.ignored).toContain('**/data/**');
  });
});

describe('Bug reports', () => {
  withTempServer();
  const PIXELS = Buffer.from([1, 2, 3]);
  const report = {
    note: 'The gate stayed shut — I sang it twice',
    screenshot: `data:image/png;base64,${PIXELS.toString('base64')}`,
    snapshot: {
      at: '2026-12-25T20:00:00.000Z',
      errors: [],
      world: {
        areaId: 'meadow',
        areaName: 'Meadow',
        entryId: 'cavern',
        beat: 12.5,
        player: {
          position: { x: 6, y: 1, z: 9 },
          elevation: 0,
          inventory: [{ spec: { song: [{ pitch: 'C4' }, [{ pitch: 'E4' }]] } }, null],
        },
      },
    },
  };

  it('are written beside the database, words, picture and world', async () => {
    const { request } = start();
    const first = await request('POST', '/api/bug-reports', report);
    const second = await request('POST', '/api/bug-reports', report);
    expect(first.body.folder).toBe('2026-12-25T20-00-00-meadow');
    expect(second.body.folder).not.toBe(first.body.folder);

    const dir = path.join(tmp, 'data/bug-reports');
    expect(fs.readdirSync(dir)).toHaveLength(2); // nothing half written left
    const read = (name) => fs.readFileSync(path.join(dir, first.body.folder, name));
    const text = read('report.md').toString();
    expect(text).toContain('The gate stayed shut — I sang it twice');
    expect(text).toContain('meadow, cell x 2.0, z 3.0');
    expect(text).toContain('Holding: C4 E4');
    expect(read('screenshot.png')).toEqual(PIXELS);
    const back = await request('GET', `/api/bug-reports/${first.body.folder}/snapshot.json`);
    expect(back.body).toEqual(report.snapshot);
  });

  it('the game being played is kept as last saved; anything else is refused', async () => {
    const { request } = start();
    expect((await request('GET', '/api/live-save')).status).toBe(404);
    await request('POST', '/api/live-save', { entryId: 'meadow', beat: 1 });
    await request('POST', '/api/live-save', { entryId: 'meadow', beat: 2 });
    expect((await request('POST', '/api/live-save', { beat: 3 })).status).toBe(500);
    expect((await request('GET', '/api/live-save')).body).toEqual({ entryId: 'meadow', beat: 2 });
  });

  it('that are no reports are refused, and none is read from outside', async () => {
    const { request } = start();
    expect((await request('POST', '/api/bug-reports', { note: 'x' })).status).toBe(500);
    const outside = await request('GET', '/api/bug-reports/..%2f..%2fetc/snapshot.json');
    expect(outside.status).toBe(404);
  });
});
