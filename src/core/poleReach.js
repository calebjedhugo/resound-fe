/**
 * poleReach — which creatures the pole can take, and whether the player can
 * see a point at all (ruled 2026-11-23, superseding "no facing checks —
 * ever" for absorbing; DESIGN.md "The inventory holds CREATURES").
 *
 * A creature is in the pole's reach when ALL of:
 *  - it is in the player's area within its absorbRange (Creature.update);
 *  - it is IN FRONT of the player: some part of its body lies within
 *    REACH_HALF_ANGLE of the effective camera heading, horizontally
 *    (CameraController.getView — mouse offset included, the heading a
 *    release aims along);
 *  - the POLE can get to it (poleReaches): the eye's sightline to the body's
 *    centre crosses no wall, storey slab or ramp wedge — and NO GATE, open
 *    or closed, plain or linked (ruled 2026-11-28: the pole never goes
 *    through a gate). Standing IN a gate's cell, every pole line starts
 *    inside that gate, so nothing is in reach there (gateAround).
 * Creature.update keeps `isAbsorbable` (and gameState.absorb.inRange: the
 * ×N reach mark, R, the absorb hint) on exactly this rule, and its
 * `reachScore` ranks the ones in reach: best centred, then nearest.
 *
 * The pole line is also the release's: a creature is never let out where
 * the player couldn't see it land, nor past a gate
 * (core/AbsorbManager.releaseSpot). When the first thing in the line's way
 * is a gate, poleReaches says where the pole meets it (the pole bounces off
 * there, core/AbsorbManager).
 */
import gameState from 'core/GameState';
import CameraController from 'core/CameraController';
import memoizeOnEntityList from 'core/entityListMemo';
import {
  CREATURE_HOVER_HEIGHT,
  ELEVATION_HEIGHT,
  FACING_STEP,
  WALL_HEIGHT,
  WORLD_SCALE,
} from 'core/constants';

// Half the pole's horizontal cone, radians: 40° either side of the heading,
// well inside the view's own half-width (~53° at 16:9) — a creature at the
// edge of the screen is not one you are facing (judged in-game 2026-11-23)
export const REACH_HALF_ANGLE = (40 * Math.PI) / 180;

// How tall a wall's box stands above its floor (one storey: WALL_HEIGHT) and
// a gate's (entities/Gate: one cell)
const GATE_HEIGHT = WORLD_SCALE;
// E27 PROTOTYPE knob (round 24): E27=0 = the pole refused in every gate's cell (rounds 13-23)
const E27_OFF = typeof process !== 'undefined' && process.env && process.env.E27 === '0';

// What can block a sightline, by cell: "gx,gz" -> [{ y, height, entity }].
// Walls and gates never move once placed (CLAUDE.md "Entity System"), so the
// map is re-derived only when the area's entity list changes. A gate is kept
// with its entity: whether it blocks depends on whether it is open now.
const blockersByCell = memoizeOnEntityList((entities) => {
  const cells = new Map();
  for (const entity of entities) {
    if (entity.type === 'wall' || entity.type === 'gate') {
      const gx = Math.round(entity.position.x / WORLD_SCALE);
      const gz = Math.round(entity.position.z / WORLD_SCALE);
      const key = `${gx},${gz}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push({
        y: entity.position.y,
        height: entity.type === 'wall' ? WALL_HEIGHT : GATE_HEIGHT,
        entity,
      });
    }
  }
  return cells;
});

/**
 * Does a blocker stop a sight whose height runs over [lo, hi] in its cell?
 * (`gatesBlock`: every gate does — the pole's rule — else an open plain gate
 * is an empty doorway the eye sees through.)
 */
function blocks(blocker, lo, hi, gatesBlock) {
  const { entity } = blocker;
  // An open plain gate is an empty doorway; a door (linked gate) shows
  // ANOTHER place when open, never this area behind it
  if (!gatesBlock && entity.type === 'gate' && entity.isOpen && !entity.link) return false;
  return hi > blocker.y && lo < blocker.y + blocker.height;
}

/** Does a ramp's solid wedge in this cell rise above the sight at (x, h, z)? */
function underRamp(ramp, x, h, z) {
  const surface = ramp.getYAtPosition(x, z);
  return surface !== null && h > ramp.position.y && h < surface - 1e-6;
}

// What a cell's blocker stopped a line with, when it is not a gate
const BLOCKED = true;

/**
 * The earliest point (share t of the segment, 0..1) where the segment
 * crosses a storey's height over a cell with that storey (not a ramp's: a
 * ramp joins it, it is no floor) — the ground's and the subfloors' too: a
 * sight down into a storey below the ground passes the floor above it.
 * Infinity if it never does.
 */
function slabCrossing(grid, from, to) {
  const dy = to.y - from.y;
  if (Math.abs(dy) <= 1e-9) return Infinity;
  const toCell = (v) => Math.round(v / WORLD_SCALE);
  const lowLevel = Math.ceil(Math.min(from.y, to.y) / ELEVATION_HEIGHT);
  const highLevel = Math.floor(Math.max(from.y, to.y) / ELEVATION_HEIGHT);
  let first = Infinity;
  for (let level = lowLevel; level <= highLevel; level += 1) {
    const tCross = (level * ELEVATION_HEIGHT - from.y) / dy;
    if (tCross > 0 && tCross < 1 && tCross < first) {
      const cx = toCell(from.x + (to.x - from.x) * tCross);
      const cz = toCell(from.z + (to.z - from.z) * tCross);
      if (grid.inBounds(cx, cz) && grid.hasLevel(cx, cz, level) && !grid.getRamp(cx, cz)) {
        first = tCross;
      }
    }
  }
  return first;
}

/**
 * Walk the segment `from` → `to` through `area`'s grid: is it clear? Walks
 * every grid cell the horizontal segment crosses (both cells where it
 * passes exactly through a corner — no squeezing between two diagonal
 * walls): a wall or closed gate (and any linked gate; with `gatesBlock`,
 * every gate) whose box the segment passes through blocks it, and so does a
 * ramp's wedge it passes under; and wherever it crosses a storey's height,
 * that storey's slab must not be there (slabCrossing). When the FIRST thing
 * in its way is a gate and `hit` is given, `hit` gets the gate, the point
 * where the segment enters its cell (its face) and that face's outward
 * normal (nx, nz); else `hit.gate` is null.
 */
function walk(area, from, to, gatesBlock, hit, fromDoor = null) {
  if (hit) hit.gate = null;
  const grid = area && area.elevationGrid;
  if (!grid) return true;
  const cells = blockersByCell(area.entities);
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dy = to.y - from.y;
  const heightAt = (t) => from.y + dy * t;
  const slabAt = slabCrossing(grid, from, to);

  // The cells the segment crosses (Amanatides & Woo), each with the stretch
  // [t0, t1] of the segment inside it
  const toCell = (v) => Math.round(v / WORLD_SCALE);
  let gx = toCell(from.x);
  let gz = toCell(from.z);
  const startX = gx;
  const startZ = gz;
  // E27: the side a line may leave the door's cell by (its facing: its own room's side)
  const outX = fromDoor ? FACING_STEP[fromDoor.facing][0] : 0;
  const outZ = fromDoor ? FACING_STEP[fromDoor.facing][1] : 0;
  const endX = toCell(to.x);
  const endZ = toCell(to.z);
  const stepX = Math.sign(dx);
  const stepZ = Math.sign(dz);
  const nextBoundary = (cell, step, start, delta) => {
    if (step === 0) return Infinity;
    const edge = (cell + step * 0.5) * WORLD_SCALE;
    return (edge - start) / delta;
  };
  let tMaxX = nextBoundary(gx, stepX, from.x, dx);
  let tMaxZ = nextBoundary(gz, stepZ, from.z, dz);
  const tDeltaX = stepX === 0 ? Infinity : WORLD_SCALE / Math.abs(dx);
  const tDeltaZ = stepZ === 0 ? Infinity : WORLD_SCALE / Math.abs(dz);

  // What stops the segment in a cell: null (nothing), a gate, or BLOCKED
  const cellBlock = (cx, cz, t0, t1) => {
    const h0 = heightAt(t0);
    const h1 = heightAt(t1);
    const lo = Math.min(h0, h1);
    const hi = Math.max(h0, h1);
    const here = cells.get(`${cx},${cz}`);
    let gate = null;
    if (here) {
      for (const blocker of here) {
        // E27 (round 24): the open door the line starts in is no stop in its own cell
        if (fromDoor && blocker.entity === fromDoor && cx === startX && cz === startZ) continue;
        if (blocks(blocker, lo, hi, gatesBlock)) {
          if (blocker.entity.type !== 'gate') return BLOCKED;
          gate = blocker.entity;
        }
      }
    }
    if (gate) return gate;
    const ramp = grid.getRamp(cx, cz);
    if (ramp) {
      for (const t of [t0, (t0 + t1) / 2, t1]) {
        if (underRamp(ramp, from.x + dx * t, heightAt(t), from.z + dz * t)) return BLOCKED;
      }
    }
    return null;
  };

  // Stopped at t in a cell entered across the face with normal (nx, nz)
  const stop = (stopper, t, nx, nz) => {
    if (hit && stopper !== BLOCKED && t <= slabAt) {
      hit.gate = stopper;
      hit.x = from.x + dx * t;
      hit.y = heightAt(t);
      hit.z = from.z + dz * t;
      hit.nx = nx;
      hit.nz = nz;
    }
    return false;
  };

  let t = 0;
  // The face the current cell was entered across (none for the first)
  let nx = 0;
  let nz = 0;
  // Bounded: a segment crosses at most |Δgx| + |Δgz| + 1 cells
  for (let guard = Math.abs(endX - gx) + Math.abs(endZ - gz) + 2; guard > 0; guard -= 1) {
    const tExit = Math.min(tMaxX, tMaxZ, 1);
    const here = cellBlock(gx, gz, t, tExit);
    if (here) return stop(here, t, nx, nz);
    if (tExit >= 1 || (gx === endX && gz === endZ)) break;
    // E27: out of the door's cell only across its facing side (else the door stops it, as before)
    if (fromDoor && gx === startX && gz === startZ) {
      const corner = Math.abs(tMaxX - tMaxZ) < 1e-9;
      const across = tMaxX < tMaxZ ? [stepX, 0] : [0, stepZ];
      if (corner || across[0] !== outX || across[1] !== outZ) return stop(fromDoor, 0, 0, 0);
    }
    if (Math.abs(tMaxX - tMaxZ) < 1e-9) {
      // Exactly through a corner: the two cells beside it count too
      const besideX = cellBlock(gx + stepX, gz, tExit, tExit);
      if (besideX) return stop(besideX, tExit, -stepX, 0);
      const besideZ = cellBlock(gx, gz + stepZ, tExit, tExit);
      if (besideZ) return stop(besideZ, tExit, 0, -stepZ);
      gx += stepX;
      gz += stepZ;
      tMaxX += tDeltaX;
      tMaxZ += tDeltaZ;
      nx = -stepX;
      nz = 0;
    } else if (tMaxX < tMaxZ) {
      gx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
      nz = 0;
    } else {
      gz += stepZ;
      tMaxZ += tDeltaZ;
      nx = 0;
      nz = -stepZ;
    }
    t = tExit;
  }
  return slabAt === Infinity;
}

/**
 * Can an eye at `from` see `to` in `area`? No wall, closed gate, linked
 * gate (open or not: it shows another place), ramp wedge or storey slab in
 * the way (walk). An open plain gate is an empty doorway: seen through.
 * @param {Area} area
 * @param {{x:number, y:number, z:number}} from
 * @param {{x:number, y:number, z:number}} to
 * @returns {boolean}
 */
export function lineOfSight(area, from, to) {
  return walk(area, from, to, false, null);
}

/**
 * Can the POLE get from an eye at `from` to `to` in `area`? As
 * lineOfSight, but every gate stops it — open or closed, plain or linked
 * (ruled 2026-11-28). When the first thing in the way is a gate, `hit` (if
 * given) gets it: `{ gate, x, y, z, nx, nz }` — where the line meets the
 * gate's face and that face's outward normal; `hit.gate` is null otherwise.
 * @param {Area} area
 * @param {{x:number, y:number, z:number}} from
 * @param {{x:number, y:number, z:number}} to
 * @param {object} [hit]
 * @returns {boolean}
 */
export function poleReaches(area, from, to, hit = null) {
  return walk(area, from, to, true, hit, openDoorAround(area, from));
}

/**
 * E27 (round 24): the door (a linked gate) whose cell an eye at `from`
 * stands in, at its storey, or null. Open or not (round 28): an eye is in a closed door's cell only
 * when the door closed round it (the player took a key of it from there); the pole must still be able
 * to clear the way out, and a closed door crosses nowhere, so nothing gets back through it. From there the pole takes across the door's facing side only
 * (its own room's side, R28): the door the eye stands in is no stop for such a line, every other
 * gate still is. A plain gate is never such a door (the pole is refused in it as before).
 * @param {Area} area
 * @param {{x:number, y:number, z:number}} from
 * @returns {Gate|null}
 */
export function openDoorAround(area, from) {
  if (E27_OFF || !area || !area.elevationGrid || !from) return null;
  const gx = Math.round(from.x / WORLD_SCALE);
  const gz = Math.round(from.z / WORLD_SCALE);
  const here = blockersByCell(area.entities).get(`${gx},${gz}`);
  if (!here) return null;
  for (const { entity, y } of here) {
    if (entity.type !== 'gate' || !entity.link || !FACING_STEP[entity.facing]) continue;
    if (from.y >= y - 1e-6 && from.y < y + GATE_HEIGHT) return entity;
  }
  return null;
}

/**
 * The gate whose cell `position` stands in at storey `level` (the player in
 * a doorway, open or not), or null. The cell is the one the pole line
 * starts in (walk), so a player in a gate reaches nothing.
 * @param {Area} area
 * @param {{x:number, z:number}} position
 * @param {number} level
 * @returns {Gate|null}
 */
export function gateAround(area, position, level) {
  if (!area || !area.elevationGrid) return null;
  const gx = Math.round(position.x / WORLD_SCALE);
  const gz = Math.round(position.z / WORLD_SCALE);
  const here = blockersByCell(area.entities).get(`${gx},${gz}`);
  if (!here) return null;
  for (const { entity } of here) {
    if (entity.type === 'gate' && Math.round(entity.position.y / ELEVATION_HEIGHT) === level) {
      return entity;
    }
  }
  return null;
}

/** Where a creature's body shows: its floating centre (CreatureLook). */
export function bodyCentreOf(creature, out = {}) {
  out.x = creature.position.x;
  out.y = creature.position.y + creature.size + CREATURE_HOVER_HEIGHT;
  out.z = creature.position.z;
  return out;
}

const scratchCentre = { x: 0, y: 0, z: 0 };

/**
 * How far off the effective camera heading `yaw` the nearest part of
 * `creature`'s body lies, horizontally (radians), or Infinity when that is
 * past the pole's cone (REACH_HALF_ANGLE).
 * @param {Creature} creature
 * @param {number} [yaw] - the effective camera heading (defaults to now's)
 * @returns {number}
 */
export function offCentre(creature, yaw = CameraController.getView(gameState)[0]) {
  const eye = gameState.player.position;
  const dx = creature.position.x - eye.x;
  const dz = creature.position.z - eye.z;
  const flat = Math.hypot(dx, dz);
  let off = 0;
  if (flat > 1e-6) {
    // Forward is (-sin yaw, -cos yaw)
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const cos = Math.max(-1, Math.min(1, (dx * fx + dz * fz) / flat));
    // Any part of its body within the cone counts (a body close by spans
    // a wide angle)
    const spread = Math.asin(Math.min(1, creature.size / flat));
    off = Math.max(0, Math.acos(cos) - spread);
  }
  return off > REACH_HALF_ANGLE ? Infinity : off;
}

/**
 * How well the pole reaches `creature` from the player now: Infinity when it
 * can't (behind the cone, or the pole can't get to it: poleReaches), else a
 * score — lower is better: how far off-centre its body is (as a share of the
 * cone's half-angle) plus how far away (as a share of its absorbRange). The
 * caller has already checked the area and the range (Creature.update).
 * @param {Creature} creature
 * @param {number} distance - its real distance from the player
 * @param {number} [yaw] - the effective camera heading (defaults to now's)
 * @returns {number}
 */
export function reachScore(creature, distance, yaw = CameraController.getView(gameState)[0]) {
  const off = offCentre(creature, yaw);
  if (off === Infinity) return Infinity;
  const area = creature.area || gameState.activeArea;
  if (!poleReaches(area, gameState.player.position, bodyCentreOf(creature, scratchCentre))) {
    return Infinity;
  }
  return off / REACH_HALF_ANGLE + distance / Math.max(creature.absorbRange, 1e-6);
}
