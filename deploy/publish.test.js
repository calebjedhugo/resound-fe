/**
 * deploy/pi/publish.py, run with the Mac's python3 on a temp database and a
 * temp web root (the Pi runs it the same way over ssh): a publish replaces
 * the database's puzzles in one transaction and logs it, then renders the
 * web root's puzzles/ (levels, manifest with the entry first, preload.js,
 * each with a .gz) in an order no page load 404s in; unchanged files keep
 * their ETags; levels no longer published go; `render` rebuilds the files
 * from the database alone; a bundle with a dangling link changes nothing.
 * And the page preloads exactly what the boot fetches: the stage's manifest
 * link plus the published preload.js, against main.js's boot run over the
 * rendered files (the build test pins the stage's side).
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import zlib from 'zlib';
import { DatabaseSync } from 'node:sqlite';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';

const PUBLISH = path.join(__dirname, 'pi/publish.py');
const FIXTURES = path.join(__dirname, '../src/__tests__/fixtures/puzzles');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');
const fixture = (id) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${id}.json`), 'utf8'));

let tmp;
let db;
let webroot;

const served = (...parts) => path.join(webroot, 'puzzles', ...parts);
const servedJson = (file) => JSON.parse(fs.readFileSync(served(file), 'utf8'));
const servedFiles = () => fs.readdirSync(served()).sort();

/** Run publish.py; returns { status, out, err }. */
function run(...args) {
  const r = spawnSync('python3', ['-I', PUBLISH, ...args, '--db', db, '--webroot', webroot], {
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** Publish a bundle (scripts/puzzles.mjs bundle's shape) of these puzzles, the first the entry. */
function publish(puzzles) {
  const file = path.join(tmp, 'bundle.json');
  fs.writeFileSync(file, JSON.stringify({ entry: puzzles[0].id, puzzles }));
  return run('publish', file);
}

function dbRows(sql) {
  const conn = new DatabaseSync(db);
  try {
    return conn.prepare(sql).all();
  } finally {
    conn.close();
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resound-publish-'));
  db = path.join(tmp, 'resound/resound.db');
  webroot = path.join(tmp, 'www');
  fs.mkdirSync(webroot);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Publishing a network', () => {
  const NETWORK = () => [fixture('portal-b'), fixture('portal-a'), fixture('floor-tiles-basic')];

  it('serves each level as published, and a manifest with the entry first', () => {
    const { status, out } = publish(NETWORK());

    expect(status).toBe(0);
    expect(out).toMatch(/live: portal-b, portal-a, floor-tiles-basic \(entry portal-b\)/);
    NETWORK().forEach((puzzle) => expect(servedJson(`${puzzle.id}.json`)).toEqual(puzzle));
    expect(servedJson('manifest.json')).toEqual({
      puzzles: NETWORK().map(({ id, name, difficulty }) => ({ id, name, difficulty })),
    });
  });

  it('puts a .gz beside every file, unzipping to exactly that file', () => {
    publish(NETWORK());

    const plain = servedFiles().filter((f) => !f.endsWith('.gz'));
    expect(plain).toEqual([
      'floor-tiles-basic.json',
      'manifest.json',
      'portal-a.json',
      'portal-b.json',
      'preload.js',
    ]);
    plain.forEach((f) => {
      expect(zlib.gunzipSync(fs.readFileSync(served(`${f}.gz`)))).toEqual(
        fs.readFileSync(served(f))
      );
    });
  });

  it('holds the network in its database and logs the publish', () => {
    publish(NETWORK());

    expect(dbRows('SELECT id FROM puzzles ORDER BY position').map((r) => r.id)).toEqual([
      'portal-b',
      'portal-a',
      'floor-tiles-basic',
    ]);
    const [log] = dbRows('SELECT published_at, entry, ids FROM publishes');
    expect(log.entry).toBe('portal-b');
    expect(JSON.parse(log.ids)).toEqual(['portal-b', 'portal-a', 'floor-tiles-basic']);
    expect(Number.isNaN(Date.parse(log.published_at))).toBe(false);
  });

  it('replaces the last publish: levels it no longer has go, unchanged files are not rewritten', () => {
    publish(NETWORK());
    fs.writeFileSync(served('notes.txt'), 'not ours'); // something the publish didn't write
    servedFiles().forEach((f) => fs.utimesSync(served(f), LONG_AGO, LONG_AGO));
    const portalA = { ...fixture('portal-a'), tempo: 70 };

    publish([portalA, fixture('portal-b')]);

    expect(servedFiles()).toEqual([
      'manifest.json',
      'manifest.json.gz',
      'notes.txt',
      'portal-a.json',
      'portal-a.json.gz',
      'portal-b.json',
      'portal-b.json.gz',
      'preload.js',
      'preload.js.gz',
    ]);
    expect(servedJson('portal-a.json')).toEqual(portalA);
    expect(servedJson('manifest.json').puzzles.map((p) => p.id)).toEqual(['portal-a', 'portal-b']);
    const mtime = (f) => fs.statSync(served(f)).mtime;
    expect(mtime('portal-b.json')).toEqual(LONG_AGO); // its ETag survives
    expect(mtime('portal-a.json')).not.toEqual(LONG_AGO);
    expect(dbRows('SELECT entry FROM publishes').map((r) => r.entry)).toEqual([
      'portal-b',
      'portal-a',
    ]);
  });

  it('writes the levels before the manifest and preload.js that name them', () => {
    publish(NETWORK());
    const changed = (f) => fs.statSync(served(f)).ctimeMs;

    NETWORK().forEach(({ id }) => {
      expect(changed(`${id}.json`)).toBeLessThanOrEqual(changed('manifest.json'));
    });
    expect(changed('manifest.json')).toBeLessThanOrEqual(changed('preload.js'));
  });

  it('renders the files again from the database alone', () => {
    publish(NETWORK());
    const before = servedFiles().map((f) => [f, fs.readFileSync(served(f))]);
    fs.rmSync(served(), { recursive: true });

    expect(run('render').status).toBe(0);

    expect(servedFiles().map((f) => [f, fs.readFileSync(served(f))])).toEqual(before);
  });
});

describe('A publish it refuses', () => {
  it('changes nothing when a link leads out of the bundle', () => {
    publish([fixture('portal-a'), fixture('portal-b')]);
    const before = servedFiles().map((f) => [f, fs.readFileSync(served(f))]);

    const { status, err } = publish([fixture('portal-a')]);

    expect(status).toBe(1);
    expect(err).toMatch(/Links to puzzles not in the bundle: portal-a -> portal-b/);
    expect(servedFiles().map((f) => [f, fs.readFileSync(served(f))])).toEqual(before);
    expect(dbRows('SELECT id FROM puzzles').length).toBe(2);
  });

  it('refuses a bundle whose entry is not first, and a render with nothing published', () => {
    const file = path.join(tmp, 'bundle.json');
    fs.writeFileSync(file, JSON.stringify({ entry: 'nowhere', puzzles: [fixture('portal-self')] }));

    expect(run('publish', file).err).toMatch(/The entry must be the first puzzle/);
    expect(run('render').err).toMatch(/Nothing published yet/);
    expect(fs.existsSync(served())).toBe(false);
  });
});

describe('The page preloads exactly what the boot fetches', () => {
  // portal-a and portal-b link to each other; portal-self has a door to itself
  const LEVELS = ['portal-a', 'portal-b', 'portal-self'];

  beforeEach(() => {
    const file = path.join(tmp, 'bundle.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ entry: 'portal-a', puzzles: LEVELS.map((id) => fixture(id)) })
    );
    execFileSync('python3', ['-I', PUBLISH, 'publish', file, '--db', db, '--webroot', webroot]);
  });

  /**
   * main.js's boot, for a page load with this query string: a deep link's
   * level fetched alongside the manifest and entered if the manifest lists
   * it, else the first level; then into the world (its neighbors load).
   * @returns {string[]} every URL it fetched
   */
  async function bootFetches(search) {
    const fetched = [];
    global.fetch = jest.fn(async (url) => {
      fetched.push(url);
      const file = path.join(webroot, url);
      if (!fs.existsSync(file)) return { ok: false, statusText: 'Not Found' };
      return { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
    });
    PuzzleLoader.clearCache();
    const requested = new URLSearchParams(search).get('puzzle');
    const requestedLoad = requested ? PuzzleLoader.load(requested) : null;
    if (requestedLoad) requestedLoad.catch(() => {});
    const puzzles = await PuzzleLoader.loadPuzzleList();
    const listed = puzzles.some(({ id }) => id === requested);
    if (!listed) PuzzleLoader.clearCache(); // startPuzzle
    PortalManager.enterWorld(await (listed ? requestedLoad : PuzzleLoader.load(puzzles[0].id)));
    await jest.runAllTimersAsync();
    PortalManager.reset();
    delete global.fetch;
    return fetched;
  }

  /**
   * What the staged page preloads for a page load with this query string:
   * the manifest (its own link, build-stage.mjs) and the links the published
   * preload.js adds.
   */
  function pagePreloads(search) {
    const added = [];
    vm.runInNewContext(fs.readFileSync(served('preload.js'), 'utf8'), {
      window: { location: { search } },
      document: { createElement: () => ({}), head: { appendChild: (link) => added.push(link) } },
      URLSearchParams,
    });
    // Each as the page's own links (crossorigin: anonymous)
    expect(added).toEqual(
      added.map(({ href }) => ({ rel: 'preload', href, as: 'fetch', crossOrigin: 'anonymous' }))
    );
    return ['/puzzles/manifest.json', ...added.map(({ href }) => href)];
  }

  it.each([
    ['the default boot', ''],
    ['an empty deep link', '?puzzle='],
    ...LEVELS.map((id) => [`a deep link to ${id}`, `?puzzle=${id}`]),
  ])('preloads exactly the JSON %s fetches, each once', async (_, search) => {
    const fetched = await bootFetches(search);

    expect(pagePreloads(search).sort()).toEqual(fetched.sort());
  });

  it("preloads the first level's chain for a deep link to a level it doesn't publish", async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {}); // the level's 404
    const fetched = await bootFetches('?puzzle=awakening');

    expect(fetched).toContain('/puzzles/awakening.json'); // fetched, not found
    expect(pagePreloads('?puzzle=awakening').sort()).toEqual(
      fetched.filter((url) => url !== '/puzzles/awakening.json').sort()
    );
  });
});
