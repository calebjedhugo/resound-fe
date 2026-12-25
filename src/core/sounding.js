/**
 * Does a sound source sound right now? The ONE definition: creature forces
 * and colour (Creature.forEachSoundSource), chord gates (Gate), doors
 * (PortalManager.seamSourcesFor). An entity with its own isSounding()
 * answers for itself (Creature); any other by its instrument playing a
 * current note. (A fountain has no currentNote: never a source here.) An
 * ambient voice is a source for no one.
 * @param {object} entity
 * @returns {boolean}
 */
export default function isSounding(entity) {
  if (!entity || !entity.instrument || entity.ambient) return false;
  if (typeof entity.isSounding === 'function') return entity.isSounding();
  return Boolean(entity.instrument.playbackState.isPlaying && entity.currentNote);
}

/**
 * How far a source carries (world units): its audibleRange, else its
 * `range` (the tests' singer), else `fallback` (the listener's own).
 * @param {object} entity
 * @param {number} fallback
 * @returns {number}
 */
export function rangeOf(entity, fallback) {
  return entity.audibleRange ?? entity.range ?? fallback;
}
