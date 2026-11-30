/**
 * The network a publish makes live (deploy/publish.sh): the entry puzzle and
 * every puzzle reachable from it through gate links (`link.puzzleId`),
 * found breadth-first. The bundle lists the entry first (the game boots into
 * the manifest's first puzzle), the rest in the store's manifest order (the
 * order the designer keeps them in; Esc's menu lists them so).
 *
 *   { entry: '<id>', puzzles: [<entry document>, ...] }
 *
 * Refuses a network with a link to a puzzle the store doesn't have: the door
 * would lead nowhere in production.
 */

/** The puzzle ids a puzzle's gates link to (its own id included if it links to itself). */
function linkedIds(puzzle) {
  return (puzzle.entities || [])
    .filter((e) => e && e.type === 'gate' && e.link && typeof e.link.puzzleId === 'string')
    .map((e) => e.link.puzzleId);
}

/**
 * @param {{ get(id: string): object|null, list(): {id: string}[] }} store
 * @param {string} entry
 * @returns {{ entry: string, puzzles: object[] }}
 */
function bundleFrom(store, entry) {
  const first = store.get(entry);
  if (!first) throw new Error(`No puzzle "${entry}"`);
  const found = new Map([[entry, first]]);
  const queue = [entry];
  const missing = [];
  while (queue.length) {
    const id = queue.shift();
    for (const target of linkedIds(found.get(id))) {
      if (!found.has(target)) {
        const puzzle = store.get(target);
        if (puzzle) {
          found.set(target, puzzle);
          queue.push(target);
        } else {
          missing.push(`${id} -> ${target}`);
        }
      }
    }
  }
  if (missing.length) {
    throw new Error(`Links to missing puzzles: ${[...new Set(missing)].join(', ')}`);
  }
  const rest = store
    .list()
    .map(({ id }) => id)
    .filter((id) => id !== entry && found.has(id));
  return { entry, puzzles: [entry, ...rest].map((id) => found.get(id)) };
}

module.exports = { bundleFrom, linkedIds };
