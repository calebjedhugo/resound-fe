/**
 * Utility functions for game logic
 */
import { HEARING_FLOOR, HEARING_MARGIN, VOICE_NEAR } from 'core/constants';

/**
 * Calculate 3D distance between two positions
 * @param {Object} pos1 - Position {x, y, z}
 * @param {Object} pos2 - Position {x, y, z}
 * @returns {number} Distance in world units
 */
export function getDistance(pos1, pos2) {
  const dx = pos2.x - pos1.x;
  const dy = pos2.y - pos1.y;
  const dz = pos2.z - pos1.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * How loud a voice is to the player: sound pressure falls as 1/distance, from
 * a source as strong as its range is long (what it carries to its edge is the
 * same faint sound for every voice, so one of less range is quieter
 * everywhere). It is heard HEARING_MARGIN farther than it acts: faint but
 * clear at its range, it fades to nothing there. Within VOICE_NEAR (right
 * beside it) it grows no louder.
 * @param {number} distance
 * @param {number} audibleRange
 * @returns {number} a gain: 0 HEARING_MARGIN past its range; over 1 only close beside a voice
 *   of long range (the master limiter's to catch)
 */
export function getDistanceVolume(distance, audibleRange) {
  const farthest = audibleRange + HEARING_MARGIN;
  if (!(audibleRange > 0 && distance < farthest)) return 0;
  return HEARING_FLOOR * audibleRange * (1 / Math.max(distance, VOICE_NEAR) - 1 / farthest);
}

/**
 * Group an array of objects by a key
 * @param {Array} array - Array to group
 * @param {string} key - Key to group by
 * @returns {Object} Grouped object
 */
export function groupBy(array, key) {
  return array.reduce((result, item) => {
    const groupKey = item[key];
    if (!result[groupKey]) {
      result[groupKey] = [];
    }
    result[groupKey].push(item);
    return result;
  }, {});
}
