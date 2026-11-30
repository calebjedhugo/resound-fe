/**
 * Repo Persistence
 *
 * Reads and writes the dev puzzle database (data/puzzles.db) through the dev
 * server (server/puzzleServer.js). Loading uses the URLs the game reads
 * (/puzzles/manifest.json, /puzzles/<id>.json); saving and deleting go
 * through /api/puzzles/<id>, revisions through /api/puzzles/<id>/revisions,
 * and the Pi backup's status is /api/sync.
 */
import { serializePuzzle } from 'editor/model/serialization';

// Told after every write or delete request completes, so state derived from
// the database (the History panel's revisions) is re-read only once it has
// actually changed.
const writeListeners = new Set();

/**
 * Call `listener` after each puzzle write or delete completes.
 * @param {() => void} listener
 * @returns {() => void} unsubscribe
 */
export function onRepoWrite(listener) {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

function notifyRepoWrite() {
  writeListeners.forEach((listener) => listener());
}

/**
 * Fetch the puzzle manifest (list of { id, name, difficulty }).
 * @returns {Promise<Array<{id: string, name: string, difficulty: number}>>}
 */
export async function listRepoPuzzles() {
  const response = await fetch('/puzzles/manifest.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`Failed to load manifest: ${response.statusText}`);
  const manifest = await response.json();
  return manifest.puzzles || [];
}

/**
 * Fetch a single puzzle's JSON from the repo by id.
 * @param {string} id
 * @returns {Promise<object>} Puzzle JSON
 */
export async function loadRepoPuzzle(id) {
  const response = await fetch(`/puzzles/${id}.json`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Failed to load puzzle ${id}: ${response.statusText}`);
  return response.json();
}

/**
 * Write the current model to the database via the dev endpoint.
 * No-op (resolves false) when the puzzle has no valid id yet.
 * @param {EditorPuzzleModel|UndoManager} model
 * @returns {Promise<boolean>} true if written, false if skipped
 */
export async function savePuzzleToRepo(model) {
  return savePuzzleJsonToRepo(serializePuzzle(model));
}

/**
 * Write an already-serialized puzzle JSON to the database. Used when
 * editing a puzzle OTHER than the open one (e.g. keeping the far side of a
 * gate link in sync) — no model round-trip, so unrelated fields are untouched.
 * @param {object} json - Full puzzle JSON (must carry a valid id)
 * @returns {Promise<boolean>} true if written, false if skipped
 */
export async function savePuzzleJsonToRepo(json) {
  const { id } = json;
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return false;
  const response = await fetch(`/api/puzzles/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(json),
  });
  notifyRepoWrite(); // even a failed write may have changed something
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).error || detail;
    } catch {
      // keep statusText
    }
    throw new Error(`Failed to save puzzle ${id}: ${detail}`);
  }
  return true;
}

/**
 * Delete a puzzle (the database keeps it as a revision) via the dev endpoint.
 * @param {string} id
 * @returns {Promise<boolean>} true if deleted
 */
export async function deletePuzzleFromRepo(id) {
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return false;
  const response = await fetch(`/api/puzzles/${id}`, { method: 'DELETE' });
  notifyRepoWrite();
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).error || detail;
    } catch {
      // keep statusText
    }
    throw new Error(`Failed to delete puzzle ${id}: ${detail}`);
  }
  return true;
}

/** The error text of a failed response: the server's own `error`, else its status. */
async function failure(response) {
  try {
    return (await response.json()).error || response.statusText;
  } catch {
    return response.statusText;
  }
}

/**
 * A puzzle's revisions, newest first. Each is the state the puzzle had
 * BEFORE `reason` ('save', 'delete', 'restore', 'import') replaced it.
 * @param {string} id
 * @returns {Promise<Array<{id: number, createdAt: number, reason: string, name: string}>>}
 */
export async function listRevisions(id) {
  const response = await fetch(`/api/puzzles/${id}/revisions`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Failed to list revisions: ${await failure(response)}`);
  return (await response.json()).revisions || [];
}

/**
 * Make a revision the puzzle's current state in the database (the state it
 * replaces is kept as a revision).
 * @param {string} id
 * @param {number} revisionId
 * @returns {Promise<object>} the restored puzzle JSON
 */
export async function restoreRevision(id, revisionId) {
  const response = await fetch(`/api/puzzles/${id}/revisions/${revisionId}/restore`, {
    method: 'POST',
  });
  notifyRepoWrite();
  if (!response.ok) throw new Error(`Failed to restore: ${await failure(response)}`);
  return (await response.json()).puzzle;
}

/**
 * The Pi backup's status (server/backupSync.js): { enabled, state, error,
 * failure, ... }; `failure` counts failure episodes.
 * @returns {Promise<object>}
 */
export async function backupStatus() {
  const response = await fetch('/api/sync', { cache: 'no-store' });
  if (!response.ok) throw new Error(`Backup status unavailable: ${response.statusText}`);
  return response.json();
}
