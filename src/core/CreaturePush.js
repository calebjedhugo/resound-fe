import CollisionDetector from 'core/CollisionDetector';
import resolveSlide from 'core/SlideResolver';
import { getFloorY } from 'core/ElevationMovement';
import { PUSH_MAX_STEP, PUSH_CLEARANCE } from 'core/constants';

// The player's path with no creature in the way: where a push goes
const PATH_RULES = Object.freeze({ ignoreCreatures: true });

// Scratch (reused every moving frame; fully overwritten before each use)
const touching = [];
const probe = { x: 0, y: 0, z: 0 };

/**
 * The player walks into creatures and PUSHES them (the designer, 2026-11-28:
 * "The player should be able to push the creatures, but the creatures cannot
 * be pushed into an open gate."). Runs on the player's move from `old` to
 * `next` BEFORE the player's own collision pass (resolveSlide), shared by
 * motion.js and the test harness's integrator (keep them in sync).
 *
 * The push follows the player's PATH: their move resolved against
 * everything but creatures (walls, cliffs, closed gates — so walking at a
 * slant along a wall pushes a creature along the wall, the way the player
 * slides). That path is swept in steps of at most PUSH_MAX_STEP. At each
 * step's end,
 * every creature the player's body would overlap there (exactly the ones
 * that would block the player: same overlap, same layer, active area) and
 * that lies AHEAD along the motion is pushed along the motion by just enough
 * to touch the body again (never more than the step: a creature is carried
 * at the player's speed, and one met at a glance is nudged only as far as
 * the glance needs). The creature moves under its own collision rules plus
 * "an open gate is a wall" (Creature.push). Then the player's own pass runs
 * as before: a creature that could not move (fully or partly) blocks them,
 * or they slide along it, exactly as an unpushable body did.
 *
 * @param {{x:number,z:number}} old  the player's position before the move
 * @param {{x:number,z:number}} next where the player's input takes them
 * @param {Object} opts
 * @param {number} opts.radius     the player's collision radius
 * @param {number} opts.priorLevel the player's layer (walk-under)
 * @param {?Object} opts.grid      the player's area's elevation grid
 * @param {number} opts.y          the player's world Y (no grid: the layer)
 * @returns {{x:number,z:number}} where the player's own pass should aim:
 *   `next`, or — a creature that would not give way partway along a long
 *   move — the end of the step that met it (so the player is not carried
 *   past a body that stayed put)
 */
function pushCreatures(old, next, opts) {
  const { radius, priorLevel, grid = null, y } = opts;
  if (next.x === old.x && next.z === old.z) return next;
  // No creature anywhere the move could touch (most frames): nothing to do
  const sweep = radius + Math.hypot(next.x - old.x, next.z - old.z) + PUSH_MAX_STEP;
  if (!CollisionDetector.anyCreatureNear(old, sweep)) return next;
  const path = resolveSlide(old, next, { ...opts, ignoreId: null, rules: PATH_RULES });
  const dx = path.x - old.x;
  const dz = path.z - old.z;
  const length = Math.hypot(dx, dz);
  if (length === 0) return next;
  const dirX = dx / length;
  const dirZ = dz / length;
  const steps = Math.ceil(length / PUSH_MAX_STEP);
  const stepLength = length / steps;

  for (let k = 1; k <= steps; k += 1) {
    const atX = k === steps ? path.x : old.x + (dx * k) / steps;
    const atZ = k === steps ? path.z : old.z + (dz * k) / steps;
    // The player's collision pass tests its candidate at the floor of the
    // cell it enters (SlideResolver canMoveTo): the same layer here
    probe.x = atX;
    probe.z = atZ;
    probe.y = grid ? getFloorY(atX, atZ, grid, priorLevel) : y;
    CollisionDetector.creaturesBlockingPlayer(probe, radius, touching);

    if (touching.length > 0) {
      // The one furthest ahead first, so a creature pushed into the space
      // another is leaving isn't stopped by it
      if (touching.length > 1) {
        touching.sort(
          (a, b) =>
            (b.position.x - atX) * dirX +
            (b.position.z - atZ) * dirZ -
            ((a.position.x - atX) * dirX + (a.position.z - atZ) * dirZ)
        );
      }
      let stuck = false;
      for (let i = 0; i < touching.length; i += 1) {
        const creature = touching[i];
        const relX = creature.position.x - atX;
        const relZ = creature.position.z - atZ;
        const ahead = relX * dirX + relZ * dirZ;
        const reach = radius + creature.size;
        // Behind or beside the body (nothing of the motion goes into it):
        // not pushed, it blocks as before. Otherwise the distance along
        // the motion that brings it back to touching: the positive root of
        // |rel + t·dir| = reach (rel lies inside the reach, so one root
        // is positive), capped at the step
        if (ahead > 0) {
          const inside = relX * relX + relZ * relZ - reach * reach;
          const t = -ahead + Math.sqrt(ahead * ahead - inside);
          const amount = Math.min(t, stepLength) + PUSH_CLEARANCE;
          creature.push(dirX * amount, dirZ * amount);
        }
        if (
          CollisionDetector.checkCircleCircleCollision(
            probe,
            radius,
            creature.position,
            creature.size
          )
        ) {
          stuck = true;
        }
      }
      // A body that stayed (partly) in the way: the player's pass takes it
      // from here (blocked, or sliding along it)
      if (stuck && k < steps) return { x: atX, z: atZ };
      if (stuck) return next;
    }
  }
  return next;
}

export default pushCreatures;
