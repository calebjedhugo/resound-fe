/**
 * The few entities per-frame code wants out of an area's list, which is mostly
 * walls: derived once and kept until the list changes (core/entityListMemo).
 * An AMBIENT voice (entities/Creature) is heard by no gate, fountain or other
 * creature, so the lists of what can be heard leave it out.
 */
import memoizeOnEntityList from 'core/entityListMemo';

/** Every gate, linked or not, open or shut. */
export const gatesOf = memoizeOnEntityList((entities) => entities.filter((e) => e.type === 'gate'));

/** Every creature that can be heard (taken or hushed ones included). */
export const creaturesOf = memoizeOnEntityList((entities) =>
  entities.filter((e) => e.type === 'creature' && !e.ambient)
);

/** Everything with an instrument that can be heard. */
export const soundSourcesOf = memoizeOnEntityList((entities) =>
  entities.filter((e) => e.instrument && !e.ambient)
);
