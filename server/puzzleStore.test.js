/**
 * The puzzle store (server/puzzleStore.js) on a real SQLite file: the
 * manifest in order, upserts, deletes kept as revisions, the revision policy
 * (a save keeps the state it replaces only when the newest revision is over
 * ten minutes old; a delete, an import and a restore always do), restores,
 * another connection's commits, and a consistent backup copy.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { openPuzzleStore, SNAPSHOT_AGE_MS } from './puzzleStore';

const puzzle = (id, fields = {}) => ({ id, name: id, difficulty: 1, entities: [], ...fields });

let tmp;
let file;
let clock;
let store;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resound-store-'));
  file = path.join(tmp, 'data/puzzles.db');
  clock = 1_000_000;
  store = openPuzzleStore(file, { now: () => clock });
});

afterEach(() => {
  store.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('The manifest', () => {
  it('lists puzzles in the order they were first saved, a new one last', () => {
    store.save(puzzle('meadow', { name: 'Meadow', difficulty: 2 }));
    store.save(puzzle('cavern'));
    store.save(puzzle('meadow', { name: 'Meadow Renamed', difficulty: 3 }));

    expect(store.list()).toEqual([
      { id: 'meadow', name: 'Meadow Renamed', difficulty: 3 },
      { id: 'cavern', name: 'cavern', difficulty: 1 },
    ]);
  });

  it('leaves out a name or difficulty the puzzle does not have', () => {
    store.save({ id: 'bare', entities: [] });

    expect(store.list()).toEqual([{ id: 'bare' }]);
  });

  it('gives a deleted puzzle that comes back a place at the end', () => {
    ['a', 'b', 'c'].forEach((id) => store.save(puzzle(id)));
    store.delete('a');
    store.save(puzzle('a'));

    expect(store.list().map(({ id }) => id)).toEqual(['b', 'c', 'a']);
  });
});

describe('Saving', () => {
  it('stores each puzzle as the document it was given', () => {
    const json = puzzle('meadow', { tempo: 90, playerStart: { x: 1, y: 0, z: 2 } });
    store.save(json);

    expect(store.get('meadow')).toEqual(json);
    expect(store.get('nowhere')).toBeNull();
  });

  it('reports whether a save changed anything', () => {
    expect(store.save(puzzle('meadow'))).toEqual({ changed: true, created: true });
    expect(store.save(puzzle('meadow'))).toEqual({ changed: false, created: false });
    expect(store.save(puzzle('meadow', { tempo: 90 }))).toEqual({
      changed: true,
      created: false,
    });
  });

  it('refuses a puzzle without a usable id', () => {
    expect(() => store.save({ id: 'bad id/..' })).toThrow('Invalid puzzle id');
    expect(() => store.save([])).toThrow();
    expect(store.list()).toEqual([]);
  });

  it('tells its listeners after each change it commits, not after a save that changed nothing', () => {
    const heard = jest.fn();
    store.onChange(heard);

    store.save(puzzle('meadow'));
    store.save(puzzle('meadow'));
    store.delete('meadow');
    store.delete('meadow');

    expect(heard).toHaveBeenCalledTimes(2);
  });
});

describe('Revisions', () => {
  const reasons = (id) => store.revisions(id).map((r) => r.reason);

  it('keeps the state a save replaces when the last revision is over ten minutes old', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 })); // no revision yet: v1 is kept
    clock += 60 * 1000;
    store.save(puzzle('meadow', { v: 3 })); // a minute later: autosave churn, nothing kept
    clock += SNAPSHOT_AGE_MS;
    store.save(puzzle('meadow', { v: 4 })); // over ten minutes since: v3 is kept

    expect(store.revisions('meadow').map((r) => store.revision('meadow', r.id).v)).toEqual([3, 1]);
    expect(reasons('meadow')).toEqual(['save', 'save']);
  });

  it('always keeps a puzzle before deleting it, and lists its revisions after', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 }));
    clock += 1000;
    store.delete('meadow');

    expect(store.get('meadow')).toBeNull();
    expect(reasons('meadow')).toEqual(['delete', 'save']);
    expect(store.revision('meadow', store.revisions('meadow')[0].id)).toEqual(
      puzzle('meadow', { v: 2 })
    );
    expect(store.deleted()).toEqual([
      { id: 'meadow', revision: store.revisions('meadow')[0].id, deletedAt: clock },
    ]);
  });

  it('always keeps the state an import replaces', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 }));
    store.save(puzzle('meadow', { v: 3 }), { reason: 'import' });

    expect(reasons('meadow')).toEqual(['import', 'save']);
  });

  it('never keeps the same state twice running', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 })); // v1 kept
    store.delete('meadow'); // v2 kept
    store.restore('meadow'); // v2 back
    store.delete('meadow'); // v2 again: already the newest

    expect(store.revisions('meadow').map((r) => store.revision('meadow', r.id).v)).toEqual([2, 1]);
  });

  it('names and dates each revision, newest first', () => {
    store.save(puzzle('meadow', { name: 'Old Name' }));
    clock += 5;
    store.save(puzzle('meadow', { name: 'New Name' }));

    expect(store.revisions('meadow')).toEqual([
      { id: expect.any(Number), createdAt: clock, reason: 'save', name: 'Old Name' },
    ]);
  });
});

describe('Restoring', () => {
  it('makes a revision current, keeping the state it replaces', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 }));
    const [first] = store.revisions('meadow');

    expect(store.restore('meadow', first.id)).toEqual(puzzle('meadow', { v: 1 }));
    expect(store.get('meadow')).toEqual(puzzle('meadow', { v: 1 }));
    expect(store.revisions('meadow')[0]).toMatchObject({ reason: 'restore' });
    expect(store.revision('meadow', store.revisions('meadow')[0].id).v).toBe(2);
  });

  it('brings a deleted puzzle back from its newest revision, last in the manifest', () => {
    store.save(puzzle('meadow', { v: 7 }));
    store.save(puzzle('cavern'));
    store.delete('meadow');

    store.restore('meadow');

    expect(store.get('meadow')).toEqual(puzzle('meadow', { v: 7 }));
    expect(store.list().map(({ id }) => id)).toEqual(['cavern', 'meadow']);
    expect(store.deleted()).toEqual([]);
  });

  it('refuses a revision that does not exist', () => {
    store.save(puzzle('meadow'));

    expect(() => store.restore('meadow', 999)).toThrow('No revision 999 of meadow');
    expect(() => store.restore('nowhere')).toThrow('No revision');
  });
});

describe('The file', () => {
  it('keeps everything across a reopen', () => {
    store.save(puzzle('meadow', { v: 1 }));
    store.save(puzzle('meadow', { v: 2 }));
    store.close();

    store = openPuzzleStore(file);

    expect(store.get('meadow').v).toBe(2);
    expect(store.revisions('meadow')).toHaveLength(1);
  });

  it("shows another connection's commits, and its data version says so", () => {
    const other = openPuzzleStore(file);
    const before = store.dataVersion();

    other.save(puzzle('cavern'));

    expect(store.get('cavern')).toEqual(puzzle('cavern'));
    expect(store.dataVersion()).not.toBe(before);
    other.close();
  });

  it('copies itself whole into a backup file, replacing an older one', () => {
    store.save(puzzle('meadow'));
    const backup = path.join(tmp, 'backup.db');
    fs.writeFileSync(backup, 'an older backup');

    store.backupTo(backup);

    const copy = new DatabaseSync(backup);
    expect(copy.prepare('SELECT id FROM puzzles').all()).toEqual([{ id: 'meadow' }]);
    copy.close();
  });
});
