/**
 * sharedWalls — the wall a door stands in is in both its places at once
 * (ruled 2026-12-29: "Walls adjacent to gates exist in both places at once").
 *
 * A door's two cells are one room with two addresses. Where one face is set
 * in a wall and the other stands open, the wall beside the first was seen
 * through the door and gone round it: it appeared at the player's side as
 * they stepped out. So a wall on either flank of one face stands beside the
 * other face too, as real there as any other: seen, solid, dampening.
 *
 * A flank is a cell beside the face, along the wall it is set in. Nothing is
 * added where a wall or anything else already stands, nor between faces set
 * in walls that run different ways (their flanks are not the same cells).
 */
import { FACING_STEP } from 'core/constants';

const heightOf = (position) => position.y || 0;

function standsAt(puzzle, x, y, z) {
  return puzzle.entities.some(
    ({ position: p }) => p && p.x === x && p.z === z && heightOf(p) === y
  );
}

/** The two cells beside a face, as steps from it: across its facing. */
function flanksOf(gate) {
  const [ahead] = FACING_STEP[gate.facing] || FACING_STEP.north;
  return ahead !== 0
    ? [
        [0, -1],
        [0, 1],
      ]
    : [
        [-1, 0],
        [1, 0],
      ];
}

const runsAlike = (a, b) => flanksOf(a)[0][0] === flanksOf(b)[0][0];

/** The ids of the other puzzles this one's gates lead to. */
export function linkedPuzzles(puzzle) {
  const ids = new Set();
  for (const { type, link } of puzzle.entities) {
    if (type === 'gate' && link && link.puzzleId && link.puzzleId !== puzzle.id) {
      ids.add(link.puzzleId);
    }
  }
  return [...ids];
}

/**
 * The walls `puzzle` gets from the far sides of its doors.
 * @param {object} puzzle - as written
 * @param {function(string): ?object} find - a linked puzzle as written
 * @returns {object[]} wall entities, `shared: true`
 */
export default function sharedWalls(puzzle, find) {
  const walls = [];
  for (const gate of puzzle.entities) {
    const { puzzleId, gateId } = (gate.type === 'gate' && gate.link) || {};
    const far = puzzleId === puzzle.id ? puzzle : puzzleId && find(puzzleId);
    const partner =
      far && far.entities.find((entity) => entity.type === 'gate' && entity.id === gateId);
    if (partner && partner !== gate && runsAlike(gate, partner)) {
      for (const [dx, dz] of flanksOf(partner)) {
        const theirs = partner.position;
        const walled = far.entities.some(
          ({ type, position: p }) =>
            type === 'wall' &&
            p.x === theirs.x + dx &&
            p.z === theirs.z + dz &&
            heightOf(p) === heightOf(theirs)
        );
        const x = gate.position.x + dx;
        const y = heightOf(gate.position);
        const z = gate.position.z + dz;
        const taken =
          standsAt(puzzle, x, y, z) ||
          walls.some(({ position: p }) => p.x === x && p.y === y && p.z === z);
        if (walled && !taken) walls.push({ type: 'wall', position: { x, y, z }, shared: true });
      }
    }
  }
  return walls;
}
