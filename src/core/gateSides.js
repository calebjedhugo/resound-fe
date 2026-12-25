/**
 * E23 (round 19): the ROOMS of a tile-built level, which are every gate's SIDES.
 *
 * The walkable floor of an area divided by its walls and by every gate that can close: the connected
 * parts of the walk graph (cells x storeys, ramps one node, walls solid, every closable gate's cell
 * taken out; an alwaysOpen face joins what it stands between). A gate has a room in front, a room
 * behind (the same one if it can be walked round), and the area's other rooms. Creatures never cross
 * a gate or a wall, so a creature stays in one room until the pole takes it. Static: walls, gates and ramps never move, so it is built once per
 * area (PuzzleLoader.buildArea) from the level's JSON. The same walk graph as the checkers'
 * (tools/checker/linkgraph.js grid/neighbours).
 */
import { WORLD_SCALE } from 'core/constants';

const D8 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

function grid(p) {
  const lv = new Map();
  const add = (x, z, y) => {
    const k = `${x},${z}`;
    if (!lv.has(k)) lv.set(k, new Set());
    lv.get(k).add(y);
  };
  p.tiles.forEach((t) => {
    for (let x = t.x1; x <= t.x2; x += 1)
      for (let z = t.z1; z <= t.z2; z += 1) add(x, z, t.elevation);
  });
  const walls = new Set();
  const gates = new Map();
  const ramps = new Map();
  p.entities.forEach((e) => {
    const { x, z } = e.position;
    const y = e.position.y || 0;
    if (e.type === 'wall') {
      walls.add(`${x},${z},${y}`);
      add(x, z, y + 1);
    } else if (e.type === 'gate') gates.set(`${x},${z},${y}`, e);
    else if (e.type === 'ramp') ramps.set(`${x},${z}`, { y, dir: e.direction });
  });
  const has = (x, z, L) => {
    const s = lv.get(`${x},${z}`);
    return Boolean(s) && s.has(L);
  };
  const solid = (x, z, L) => walls.has(`${x},${z},${L}`) || gates.has(`${x},${z},${L}`);
  return { levels: lv, walls, gates, ramps, has, solid };
}

function neighbours(G, node, blocked) {
  const [xs, zs, ls] = node.split(',');
  const x = +xs;
  const z = +zs;
  const out = [];
  const enterable = (nx, nz, L) => {
    if (G.walls.has(`${nx},${nz},${L}`)) return false;
    if (blocked.has(`${nx},${nz},${L}`)) return false;
    return G.has(nx, nz, L);
  };
  const here = ls === 'r' ? G.ramps.get(`${x},${z}`) : null;
  const levelsHere = here ? [here.y, here.y + 1] : [+ls];
  D8.forEach(([dx, dz]) => {
    const nx = x + dx;
    const nz = z + dz;
    const diag = dx && dz;
    const nr = G.ramps.get(`${nx},${nz}`);
    levelsHere.forEach((L) => {
      if (diag && (G.solid(x + dx, z, L) || G.solid(x, z + dz, L))) return;
      if (nr) {
        if (diag) return;
        if (here) {
          if (Math.abs(here.y - nr.y) <= 1) out.push(`${nx},${nz},r`);
          return;
        }
        if (L === nr.y || L === nr.y + 1) out.push(`${nx},${nz},r`);
        return;
      }
      if (enterable(nx, nz, L)) out.push(`${nx},${nz},${L}`);
    });
  });
  return out;
}

/**
 * @param {object} puzzleData - a tile-built level (`tiles`); anything else: null (the rule is off)
 * @returns {?{forGate: function(gate): ?object}}
 */
export function buildSideMaps(puzzleData) {
  if (!puzzleData || !Array.isArray(puzzleData.tiles) || puzzleData.tiles.length === 0) return null;
  const G = grid(puzzleData);
  const nodes = [];
  G.levels.forEach((set, k) => {
    const [x, z] = k.split(',').map(Number);
    if (G.ramps.has(k)) {
      nodes.push(`${k},r`);
      return;
    }
    set.forEach((L) => {
      if (!G.walls.has(`${x},${z},${L}`)) nodes.push(`${x},${z},${L}`);
    });
  });
  // ROOMS: the floor divided by its walls and by every gate that can close (an alwaysOpen face never
  // shuts: it joins what it stands between). Every gate's sides are these rooms (one map per area).
  const blocked = new Set();
  G.gates.forEach((g, k) => {
    if (!g.alwaysOpen) blocked.add(k);
  });
  const comp = new Map();
  let n = 0;
  const fill = (start, id) => {
    const q = [start];
    comp.set(start, id);
    for (let i = 0; i < q.length; i += 1) {
      neighbours(G, q[i], blocked).forEach((nb) => {
        if (!comp.has(nb) && !blocked.has(nb)) {
          comp.set(nb, id);
          q.push(nb);
        }
      });
    }
  };
  nodes.forEach((start) => {
    if (comp.has(start) || blocked.has(start)) return;
    fill(start, n);
    n += 1;
  });
  const roomIds = new Set();
  comp.forEach((c) => roomIds.add(c));
  const nodeAt = (gx, gz, level) => {
    const k = `${gx},${gz}`;
    if (G.ramps.has(k)) return `${k},r`;
    const set = G.levels.get(k);
    if (!set) return null;
    if (set.has(level) && !G.walls.has(`${k},${level}`)) return `${k},${level}`;
    let best = null;
    set.forEach((L) => {
      if (G.walls.has(`${k},${L}`)) return;
      if (best === null || Math.abs(L - level) < Math.abs(best - level)) best = L;
    });
    return best === null ? null : `${k},${best}`;
  };
  const rooms = {
    count: n,
    sides: () => roomIds,
    sideAt(pos, storey) {
      const gx = Math.round(pos.x / WORLD_SCALE);
      const gz = Math.round(pos.z / WORLD_SCALE);
      const node = nodeAt(gx, gz, Math.round(storey || 0));
      if (!node) return null;
      const c = comp.get(node);
      return c === undefined ? null : c;
    },
  };
  return {
    /** The rooms (every gate's sides): `{count, sides(), sideAt(worldPos, storey)}` */
    forGate() {
      return rooms;
    },
    rooms,
  };
}
/** A stable key for a creature, the same after its area is pruned and rebuilt (core/WorldMemory) */
let anon = 0;
export function creatureKey(c) {
  if (!c) return null;
  if (c.origin) return `o:${c.origin.puzzleId}#${c.origin.index}`;
  if (c.releasedAs) return `r:${c.releasedAs.puzzleId}#${c.releasedAs.key}`;
  if (!c._sideKey) {
    anon += 1;
    c._sideKey = `x:${anon}`;
  }
  return c._sideKey;
}
