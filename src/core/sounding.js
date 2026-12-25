/**
 * E17: does a sound source sound right now? The ONE definition, used by
 * creature forces and colour (Creature.forEachSoundSource,
 * calculateForces), chord gates (Gate._collectHeard), E16
 * (AbsorbManager) and doors (PortalManager.seamSourcesFor).
 * An entity with its own isSounding() answers for itself (a creature: a
 * drone from construction until taken, anything else while its instrument
 * plays a current note); any other source (a fountain, the tests' singer)
 * by today's test: an instrument playing and a current note. A fountain
 * has no currentNote, so it is never a source here (as today).
 * @param {object} entity
 * @returns {boolean}
 */
export default function isSounding(entity) {
  if (!entity || !entity.instrument) return false;
  // E14 (round 25): an ambient voice is no source for anyone (forces, colour, chord gates, E16, doors)
  if (entity.ambient) return false;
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
