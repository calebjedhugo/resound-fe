/**
 * The puzzle store: every level as one JSON document in a SQLite database
 * (data/puzzles.db in dev), in manifest order, with revisions kept to undo
 * a bad edit or bring back a deleted level.
 *
 *   puzzles(id PK, name, difficulty, position, data, updated_at)
 *   revisions(id, puzzle_id, data, created_at, reason)
 *
 * A revision is the state a puzzle had BEFORE something replaced it: taken on
 * a save when that puzzle's newest revision is over SNAPSHOT_AGE_MS old (the
 * editor autosaves every edit, so not on each one), and always before a
 * delete, a restore or an import. A revision identical to the newest one is
 * not taken twice. Times are epoch milliseconds.
 *
 * Shared by the dev server (server/puzzleServer.js), the CLI
 * (scripts/puzzles.mjs) and the deploy bundle (server/puzzleBundle.js).
 * CommonJS so plain Node (the CLI), Jest and Vite's config loader all load
 * it as it is. node:sqlite needs Node >= 22.13.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const SNAPSHOT_AGE_MS = 10 * 60 * 1000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS puzzles (
    id TEXT PRIMARY KEY,
    name,
    difficulty,
    position INTEGER NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    puzzle_id TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    reason TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS revisions_by_puzzle ON revisions (puzzle_id, id);
`;

/** A manifest entry's value: what the document says, or nothing. */
const summaryValue = (value) =>
  typeof value === 'string' || typeof value === 'number' ? value : null;

function checkPuzzle(puzzle) {
  if (!puzzle || typeof puzzle !== 'object' || Array.isArray(puzzle)) {
    throw new Error('A puzzle is a JSON object');
  }
  if (typeof puzzle.id !== 'string' || !ID_PATTERN.test(puzzle.id)) {
    throw new Error(`Invalid puzzle id: ${JSON.stringify(puzzle.id)}`);
  }
}

/**
 * Open (creating if need be) the store in `file`.
 * @param {string} file - the database file (':memory:' for none)
 * @param {object} [options]
 * @param {() => number} [options.now] - the clock (epoch ms)
 */
function openPuzzleStore(file, { now = () => Date.now() } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const q = {
    list: db.prepare('SELECT id, name, difficulty FROM puzzles ORDER BY position, id'),
    row: db.prepare('SELECT data, position FROM puzzles WHERE id = ?'),
    nextPosition: db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS position FROM puzzles'),
    upsert: db.prepare(
      `INSERT INTO puzzles (id, name, difficulty, position, data, updated_at)
       VALUES (:id, :name, :difficulty, :position, :data, :updatedAt)
       ON CONFLICT (id) DO UPDATE SET name = :name, difficulty = :difficulty,
         data = :data, updated_at = :updatedAt`
    ),
    remove: db.prepare('DELETE FROM puzzles WHERE id = ?'),
    newestRevision: db.prepare(
      'SELECT id, data, created_at FROM revisions WHERE puzzle_id = ? ORDER BY id DESC LIMIT 1'
    ),
    addRevision: db.prepare(
      'INSERT INTO revisions (puzzle_id, data, created_at, reason) VALUES (?, ?, ?, ?)'
    ),
    revisions: db.prepare(
      `SELECT id, created_at, reason, json_extract(data, '$.name') AS name
       FROM revisions WHERE puzzle_id = ? ORDER BY id DESC`
    ),
    revision: db.prepare('SELECT data FROM revisions WHERE puzzle_id = ? AND id = ?'),
    deleted: db.prepare(
      `SELECT puzzle_id AS id, MAX(id) AS revision, MAX(created_at) AS deleted_at
       FROM revisions WHERE puzzle_id NOT IN (SELECT id FROM puzzles)
       GROUP BY puzzle_id ORDER BY deleted_at DESC`
    ),
    dataVersion: db.prepare('PRAGMA data_version'),
  };

  const listeners = new Set();
  const changed = () => listeners.forEach((listener) => listener());

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Keep `data` (the state about to be replaced) as a revision, if it isn't the newest one. */
  function snapshot(id, data, reason, { always }) {
    const newest = q.newestRevision.get(id);
    if (newest && newest.data === data) return;
    if (!always && newest && now() - newest.created_at <= SNAPSHOT_AGE_MS) return;
    q.addRevision.run(id, data, now(), reason);
  }

  /** Write `data` (JSON text) as puzzle `id`; a new id goes last. */
  function write(id, puzzle, data, existing) {
    q.upsert.run({
      id,
      name: summaryValue(puzzle.name),
      difficulty: summaryValue(puzzle.difficulty),
      position: existing ? existing.position : q.nextPosition.get().position,
      data,
      updatedAt: now(),
    });
  }

  return {
    /** The manifest: [{ id, name, difficulty }] in order (a field the puzzle lacks is left out). */
    list() {
      return q.list.all().map(({ id, name, difficulty }) => ({
        id,
        ...(name === null ? {} : { name }),
        ...(difficulty === null ? {} : { difficulty }),
      }));
    },

    /** A puzzle's document, or null. */
    get(id) {
      const row = q.row.get(id);
      return row ? JSON.parse(row.data) : null;
    },

    /**
     * Upsert a puzzle (a new id goes last). The state it replaces becomes a
     * revision per the policy above (`reason` 'save'); 'import' and 'restore'
     * always keep it.
     * @returns {{ changed: boolean, created: boolean }}
     */
    save(puzzle, { reason = 'save' } = {}) {
      checkPuzzle(puzzle);
      const data = JSON.stringify(puzzle);
      const result = transaction(() => {
        const existing = q.row.get(puzzle.id);
        if (existing && existing.data === data) return { changed: false, created: false };
        if (existing) snapshot(puzzle.id, existing.data, reason, { always: reason !== 'save' });
        write(puzzle.id, puzzle, data, existing);
        return { changed: true, created: !existing };
      });
      if (result.changed) changed();
      return result;
    },

    /** Delete a puzzle, keeping its last state as a revision. @returns {boolean} whether it existed */
    delete(id) {
      const existed = transaction(() => {
        const existing = q.row.get(id);
        if (!existing) return false;
        snapshot(id, existing.data, 'delete', { always: true });
        q.remove.run(id);
        return true;
      });
      if (existed) changed();
      return existed;
    },

    /** A puzzle's revisions, newest first: [{ id, createdAt, reason, name }]. Deleted puzzles too. */
    revisions(id) {
      return q.revisions.all(id).map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        reason: r.reason,
        name: r.name,
      }));
    },

    /** One revision's document, or null. */
    revision(id, revisionId) {
      const row = q.revision.get(id, Number(revisionId));
      return row ? JSON.parse(row.data) : null;
    },

    /** Puzzles that are gone but have revisions: [{ id, revision, deletedAt }], latest first. */
    deleted() {
      return q.deleted.all().map((r) => ({
        id: r.id,
        revision: r.revision,
        deletedAt: r.deleted_at,
      }));
    },

    /**
     * Make a revision the puzzle's current state (a deleted puzzle comes back,
     * last in the manifest). The state it replaces is kept as a revision.
     * @param {string} id
     * @param {number} [revisionId] - default: the newest
     * @returns {object} the restored document
     */
    restore(id, revisionId) {
      const restored = transaction(() => {
        const target =
          revisionId === undefined
            ? q.newestRevision.get(id)
            : { data: (q.revision.get(id, Number(revisionId)) || {}).data };
        if (!target || !target.data) {
          throw new Error(
            `No revision ${revisionId === undefined ? '' : `${revisionId} `}of ${id}`
          );
        }
        const existing = q.row.get(id);
        if (existing) snapshot(id, existing.data, 'restore', { always: true });
        const puzzle = JSON.parse(target.data);
        write(id, puzzle, target.data, existing);
        return puzzle;
      });
      changed();
      return restored;
    },

    /** Call `listener` after each change this store commits. @returns {() => void} unsubscribe */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Changes whenever ANOTHER connection (the CLI, say) commits to the file. */
    dataVersion() {
      return q.dataVersion.get().data_version;
    },

    /** A consistent copy of the whole database in `file` (replaced if it exists). */
    backupTo(copyFile) {
      fs.rmSync(copyFile, { force: true });
      db.exec(`VACUUM INTO '${path.resolve(copyFile).replace(/'/g, "''")}'`);
    },

    close() {
      listeners.clear();
      db.close();
    },
  };
}

module.exports = { openPuzzleStore, ID_PATTERN, SNAPSHOT_AGE_MS };
