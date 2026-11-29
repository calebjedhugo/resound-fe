import { WORLD_SCALE, ELEVATION_HEIGHT } from 'core/constants';

/**
 * A ramp's shape, in one place: the way it rises as a unit HEADING on the
 * ground (x east, z south; north = -z, as gates and the spawn face) and its
 * rise over its run. Height sampling (entities/Ramp), the drawn wedge's
 * turn, the floor's ramp-end edges (entities/Floor), the validator and the
 * editor's ramp chains all read it, so nothing else hard-wires the four
 * names. A ramp at any angle (DESIGN.md "Ramps at any angle") would only
 * add a heading that is not one of these four.
 */
export const RAMP_HEADINGS = Object.freeze({
  north: Object.freeze({ x: 0, z: -1 }),
  east: Object.freeze({ x: 1, z: 0 }),
  south: Object.freeze({ x: 0, z: 1 }),
  west: Object.freeze({ x: -1, z: 0 }),
});

/** A ramp climbs one storey over one cell. */
export const RAMP_RISE = ELEVATION_HEIGHT;
export const RAMP_RUN = WORLD_SCALE;

/**
 * The unit heading a ramp rises along (north when it names none).
 * @param {string} [direction]
 * @returns {{x: number, z: number}}
 */
export function rampHeading(direction) {
  return RAMP_HEADINGS[direction] || RAMP_HEADINGS.north;
}

/**
 * The yaw that turns geometry whose high edge is at local -Z (the shared
 * wedge, entities/EntityLook) to rise along `heading`: three's rotation.y
 * takes -Z to (-sin yaw, -cos yaw). North 0, east -PI/2, west PI/2 (as
 * core/playerView faces the spawn).
 * @param {{x: number, z: number}} heading
 * @returns {number}
 */
export function headingYaw(heading) {
  return Math.atan2(-heading.x, -heading.z) + 0; // + 0: north is 0, never -0
}

/**
 * How far up a ramp (0 at its low edge, 1 at its high edge) a ground offset
 * from its centre is: the offset along the heading over the run, clamped.
 * @param {number} dx - world offset from the ramp's centre
 * @param {number} dz
 * @param {{x: number, z: number}} heading
 * @param {number} [run]
 * @returns {number}
 */
export function rampProgress(dx, dz, heading, run = RAMP_RUN) {
  const along = dx * heading.x + dz * heading.z;
  return Math.max(0, Math.min(1, along / run + 0.5));
}

/**
 * The cell a ramp's high end leads onto (grid units).
 * @param {{x: number, z: number, direction?: string}} ramp
 * @returns {{x: number, z: number}}
 */
export function rampHighCell(ramp) {
  const heading = rampHeading(ramp.direction);
  return { x: ramp.x + Math.round(heading.x), z: ramp.z + Math.round(heading.z) };
}
