/**
 * soundPath — how far a sound counts as having come inside one area (ruled
 * 2026-12-29: "Wall should dampen that sound ... dampen; not block").
 *
 * The straight way, and WALL_DAMPING units more for every unit of it that
 * runs through a wall. It grows with the thickness crossed, so a voice fades
 * smoothly as a corner comes between; no wall cuts it off by itself. ONE rule
 * for everything a voice reaches: gates, fountains, other creatures, the
 * player's ear. Gates do not dampen (a shut door has its own leak).
 */
import memoizeOnEntityList from 'core/entityListMemo';
import { getDistance } from 'core/utils';
import { WALL_DAMPING, WALL_HEIGHT, WORLD_SCALE } from 'core/constants';

// A voice and an ear stand this far above the floor they are given on
const EAR_HEIGHT = 1.5;

const COLUMN = 1 << 13; // more cells than any level is deep
const keyOf = (gx, gz) => gx * COLUMN + gz;

// Walls never move: cell -> the floors' heights walls stand on there
const wallsByCell = memoizeOnEntityList((entities) => {
  const cells = new Map();
  for (const { type, position } of entities) {
    if (type === 'wall') {
      const key = keyOf(Math.round(position.x / WORLD_SCALE), Math.round(position.z / WORLD_SCALE));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(position.y);
    }
  }
  return cells;
});

/** The share of a line, over its stretch [t0, t1], inside walls on `floors`. */
function shareInside(floors, y, dy, t0, t1) {
  let share = 0;
  for (const floor of floors) {
    if (Math.abs(dy) < 1e-9) {
      if (y >= floor && y < floor + WALL_HEIGHT) share += t1 - t0;
    } else {
      const a = (floor - y) / dy;
      const b = (floor + WALL_HEIGHT - y) / dy;
      share += Math.max(0, Math.min(t1, Math.max(a, b)) - Math.max(t0, Math.min(a, b)));
    }
  }
  return share;
}

/**
 * How much of the straight line between two places runs through walls.
 * @param {Area} area
 * @param {{x:number, y:number, z:number}} from
 * @param {{x:number, y:number, z:number}} to
 * @param {number} [fromHeight] - of the ear or mouth above `from`
 * @returns {number} world units
 */
export function wallBetween(area, from, to, fromHeight = EAR_HEIGHT) {
  if (!area || !area.entities) return 0;
  const cells = wallsByCell(area.entities);
  if (cells.size === 0) return 0;
  const y = from.y + fromHeight;
  const dx = to.x - from.x;
  const dy = to.y + EAR_HEIGHT - y;
  const dz = to.z - from.z;
  let gx = Math.round(from.x / WORLD_SCALE);
  let gz = Math.round(from.z / WORLD_SCALE);
  const stepX = Math.sign(dx);
  const stepZ = Math.sign(dz);
  const perX = stepX === 0 ? Infinity : WORLD_SCALE / Math.abs(dx);
  const perZ = stepZ === 0 ? Infinity : WORLD_SCALE / Math.abs(dz);
  let nextX = stepX === 0 ? Infinity : ((gx + stepX * 0.5) * WORLD_SCALE - from.x) / dx;
  let nextZ = stepZ === 0 ? Infinity : ((gz + stepZ * 0.5) * WORLD_SCALE - from.z) / dz;
  let share = 0;
  let t = 0;
  while (t < 1) {
    const end = Math.min(nextX, nextZ, 1);
    const floors = cells.get(keyOf(gx, gz));
    if (floors) share += shareInside(floors, y, dy, t, end);
    if (nextX <= nextZ) {
      gx += stepX;
      nextX += perX;
    } else {
      gz += stepZ;
      nextZ += perZ;
    }
    t = end;
  }
  return share * Math.hypot(dx, dy, dz);
}

/**
 * @param {Area} area - both places' area
 * @param {{x:number, y:number, z:number}} from
 * @param {{x:number, y:number, z:number}} to
 * @param {number} [within] - past this the straight way alone is answer enough
 * @param {number} [fromHeight]
 * @returns {number}
 */
export function soundDistance(area, from, to, within = Infinity, fromHeight = EAR_HEIGHT) {
  const straight = getDistance(from, to);
  if (straight > within) return straight;
  return straight + WALL_DAMPING * wallBetween(area, from, to, fromHeight);
}
