/**
 * The puzzles CLI (scripts/puzzles.mjs), run as a real process on a temp
 * database: importing files and directories (a directory in its manifest's
 * order), exporting, listing, revisions and restoring (a deleted puzzle
 * included), and the bundle a publish ships: the entry and everything its
 * gate links reach, refused when a link leads to a missing puzzle.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { openPuzzleStore } from '../server/puzzleStore';

const CLI = path.join(__dirname, 'puzzles.mjs');

let tmp;
let db;

/** Run the CLI; resolves { status, out, err }. */
function cli(...args) {
  const r = spawnSync(process.execPath, ['--no-warnings', CLI, '--db', db, ...args], {
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const puzzle = (id, fields = {}) => ({ id, name: id, difficulty: 1, entities: [], ...fields });
const gate = (puzzleId) => ({ type: 'gate', link: { puzzleId, gateId: 'g1' } });
const write = (file, json) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json));
  return file;
};
/** What the database holds, read through the store. */
function stored(fn) {
  const store = openPuzzleStore(db);
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resound-cli-'));
  db = path.join(tmp, 'puzzles.db');
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('import', () => {
  it("imports a directory in its manifest's order, then any file it doesn't list", () => {
    const dir = path.join(tmp, 'puzzles');
    ['zeta', 'alpha', 'mid', 'unlisted'].forEach((id) =>
      write(path.join(dir, `${id}.json`), puzzle(id))
    );
    write(path.join(dir, 'manifest.json'), {
      puzzles: ['mid', 'zeta', 'alpha'].map((id) => ({ id, name: id, difficulty: 1 })),
    });

    const { status, out } = cli('import', dir);

    expect(status).toBe(0);
    expect(out).toMatch(/added\tmid/);
    expect(stored((s) => s.list().map(({ id }) => id))).toEqual([
      'mid',
      'zeta',
      'alpha',
      'unlisted',
    ]);
    expect(stored((s) => s.get('zeta'))).toEqual(puzzle('zeta'));
  });

  it('upserts a file, keeping what it replaced as a revision', () => {
    cli('import', write(path.join(tmp, 'a.json'), puzzle('meadow', { v: 1 })));

    const again = cli('import', write(path.join(tmp, 'a.json'), puzzle('meadow', { v: 1 })));
    const changed = cli('import', write(path.join(tmp, 'b.json'), puzzle('meadow', { v: 2 })));

    expect(again.out).toMatch(/unchanged\tmeadow/);
    expect(changed.out).toMatch(/updated\tmeadow/);
    expect(stored((s) => s.get('meadow').v)).toBe(2);
    expect(stored((s) => s.revisions('meadow').map((r) => r.reason))).toEqual(['import']);
  });

  it('refuses a file that is not a puzzle', () => {
    const file = path.join(tmp, 'bad.json');
    fs.writeFileSync(file, '{ not json');

    const { status, err } = cli('import', file);

    expect(status).toBe(1);
    expect(err).toMatch(/Can't read/);
  });
});

describe('export, list, revisions and restore', () => {
  beforeEach(() => {
    stored((s) => {
      s.save(puzzle('meadow', { v: 1 }));
      s.save(puzzle('meadow', { v: 2 }));
      s.save(puzzle('cavern'));
    });
  });

  it('exports a puzzle as pretty JSON, to stdout or a file', () => {
    expect(JSON.parse(cli('export', 'meadow').out)).toEqual(puzzle('meadow', { v: 2 }));

    const file = path.join(tmp, 'out.json');
    cli('export', 'meadow', file);
    expect(fs.readFileSync(file, 'utf8')).toBe(
      `${JSON.stringify(puzzle('meadow', { v: 2 }), null, 2)}\n`
    );
    expect(cli('export', 'nowhere').status).toBe(1);
  });

  it('lists the puzzles in order, and deleted ones after them', () => {
    stored((s) => s.delete('cavern'));

    const { out } = cli('list');

    expect(out).toMatch(/^meadow\tmeadow\t1\t1 revisions\n/);
    expect(out).toMatch(/deleted \(bring back with: restore <id>\):\ncavern\trevision \d+/);
  });

  it('restores a revision by its id', () => {
    const [{ id: rev }] = stored((s) => s.revisions('meadow'));

    expect(cli('revisions', 'meadow').out).toMatch(new RegExp(`^${rev}\\t.*\\tbefore save\\t`));
    expect(cli('restore', 'meadow', String(rev)).status).toBe(0);
    expect(stored((s) => s.get('meadow').v)).toBe(1);
  });

  it('brings a deleted puzzle back', () => {
    stored((s) => s.delete('meadow'));

    expect(cli('restore', 'meadow').out).toMatch(/restored meadow/);
    expect(stored((s) => s.get('meadow'))).toEqual(puzzle('meadow', { v: 2 }));
    expect(cli('restore', 'nowhere').status).toBe(1);
  });
});

describe('bundle', () => {
  const bundleFile = () => path.join(tmp, 'bundle.json');
  const bundled = () => JSON.parse(fs.readFileSync(bundleFile(), 'utf8'));

  it('holds the entry and every puzzle its links reach, the entry first', () => {
    stored((s) => {
      s.save(puzzle('far'));
      s.save(puzzle('island')); // linked to nothing, links nowhere
      s.save(puzzle('hall', { entities: [gate('far'), gate('hall')] }));
      s.save(puzzle('start', { entities: [gate('hall')] }));
    });

    const { status } = cli('bundle', 'start', bundleFile());

    expect(status).toBe(0);
    expect(bundled().entry).toBe('start');
    // The entry first; the rest in the store's order
    expect(bundled().puzzles.map((p) => p.id)).toEqual(['start', 'far', 'hall']);
    expect(bundled().puzzles[2]).toEqual(puzzle('hall', { entities: [gate('far'), gate('hall')] }));
  });

  it('refuses a network with a link to a missing puzzle', () => {
    stored((s) => {
      s.save(puzzle('start', { entities: [gate('hall')] }));
      s.save(puzzle('hall', { entities: [gate('gone')] }));
    });

    const { status, err } = cli('bundle', 'start', bundleFile());

    expect(status).toBe(1);
    expect(err).toMatch(/Links to missing puzzles: hall -> gone/);
    expect(fs.existsSync(bundleFile())).toBe(false);
  });

  it('refuses an entry it does not have', () => {
    expect(cli('bundle', 'nowhere', bundleFile()).err).toMatch(/No puzzle "nowhere"/);
  });
});
