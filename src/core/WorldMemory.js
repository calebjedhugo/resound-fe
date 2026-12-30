/**
 * WorldMemory — the world remembers everything that happened in it, across
 * area pruning (ruled 2026-11-23; it grew out of the pole's CreatureRegistry).
 *
 * The world keeps only the active area and its neighbours live; any other
 * area is PRUNED (PortalManager._afterActiveChange) and built again from its
 * puzzle JSON on the next visit (PuzzleLoader.buildArea). Without a memory a
 * revisit would reset it: lured creatures back where they began, opened
 * doors locked, a fountain dry again. So, per puzzle id:
 *  - STATE: what each of the puzzle's own entities (by its index in the
 *    puzzle's `entities`) had become when its area was pruned — whatever its
 *    `saveState()` returns (a creature: where it stands, its layer, its
 *    drift, its voice and the phase it sings on; a gate: open, the
 *    keys taken from it, its openings; a fountain: activated).
 *    buildArea hands it back to the entity it builds (`restoreState`; a
 *    creature is built from it).
 *  - ABSORBED: the puzzle's own creatures the pole has taken. buildArea
 *    skips them — a creature in a slot never also stands where it began.
 *  - RELEASED: creatures the pole let out here, each a record of the same
 *    shape as a creature's saved state (its spec, where it stands...).
 *    buildArea builds them again.
 * A creature taken again from where it was released is forgotten there. A
 * new world (PortalManager.reset) remembers nothing.
 *
 * A creature's song stays in time across a prune: it is rebuilt singing on
 * the phase it had (Creature `phase`: its next sing beat comes from the ONE
 * world clock, never from the moment of the rebuild).
 *
 * The waystone the player last stood on is remembered by place, world-wide
 * (gameState.activeWaystone), so it needs nothing here. What the memory
 * costs: a snapshot reads each entity of the area once; a rebuild looks each
 * up once (measured 2026-11-23: see DESIGN.md).
 */
let nextKey = 1;
const states = new Map(); // puzzleId -> Map<entity index, saved state>
const absorbed = new Map(); // puzzleId -> Set<entity index>
const released = new Map(); // puzzleId -> Map<key, saved state>
// Every gate that has ever opened ("<puzzleId>:<gateId>"): what an ambient
// voice waits for (Creature.ambientAfter), its area loaded or not
const opened = new Set();
// Which entity of the puzzle each index is (signatureOf), for a saved game
const signatures = new Map(); // puzzleId -> Map<entity index, signature>

/**
 * What makes an entity of a puzzle's JSON the same one after the level was
 * edited: its kind, place, name and song (hashed). A setting changed beside
 * these leaves it the same.
 * @param {object} data - an entry of the puzzle's `entities`
 * @returns {string}
 */
export function signatureOf({ type, id, position, song, mode, data = {} }) {
  const { x, y, z } = position;
  const text = JSON.stringify([type, id, x, y, z, song || data.song, mode, data.interval]);
  let hash = 5381;
  // eslint-disable-next-line no-bitwise
  for (let i = 0; i < text.length; i += 1) hash = (hash * 33 + text.charCodeAt(i)) >>> 0;
  return `${type}-${hash.toString(36)}`;
}

/** Where the entity saved as (index, signature) is in the level now, or -1. */
function findEntity(entities, index, signature, taken) {
  if (entities[index] && !taken.has(index) && signatureOf(entities[index]) === signature) {
    return index;
  }
  return entities.findIndex((e, i) => !taken.has(i) && signatureOf(e) === signature);
}

const WorldMemory = {
  /**
   * An entity of `puzzleId` built from its JSON: remember where it came from.
   * @param {Entity} entity
   * @param {string} puzzleId
   * @param {number} index - its index in the puzzle's `entities`
   * @param {object} [data] - its entry there
   */
  tagOrigin(entity, puzzleId, index, data = null) {
    entity.origin = { puzzleId, index };
    if (!data) return;
    if (!signatures.has(puzzleId)) signatures.set(puzzleId, new Map());
    signatures.get(puzzleId).set(index, signatureOf(data));
  },

  /**
   * What the puzzle's entity at `index` had become when its area was last
   * pruned, or null (never pruned: it starts as its JSON says).
   * @returns {?object}
   */
  stateOf(puzzleId, index) {
    const here = states.get(puzzleId);
    return (here && here.get(index)) || null;
  },

  /** Is the puzzle's creature at `index` in a slot (or out somewhere else)? */
  isAbsorbed(puzzleId, index) {
    const taken = absorbed.get(puzzleId);
    return Boolean(taken && taken.has(index));
  },

  /**
   * The pole took `creature`: it must not come back where it was.
   * @param {Creature} creature
   */
  absorb(creature) {
    if (creature.origin) {
      const { puzzleId, index } = creature.origin;
      if (!absorbed.has(puzzleId)) absorbed.set(puzzleId, new Set());
      absorbed.get(puzzleId).add(index);
      const here = states.get(puzzleId);
      if (here) here.delete(index);
    }
    if (creature.releasedAs) {
      const { puzzleId, key } = creature.releasedAs;
      const here = released.get(puzzleId);
      if (here) here.delete(key);
      creature.releasedAs = null;
    }
  },

  /**
   * The pole let `creature` out in `puzzleId`: it lives there from now on,
   * across prunes.
   * @param {Creature} creature
   * @param {string} puzzleId
   */
  release(creature, puzzleId) {
    if (!puzzleId) return;
    const key = nextKey;
    nextKey += 1;
    if (!released.has(puzzleId)) released.set(puzzleId, new Map());
    released.get(puzzleId).set(key, creature.saveState());
    creature.releasedAs = { puzzleId, key };
  },

  /**
   * The creatures released in `puzzleId`, for its build: each `{key, state}`.
   * @param {string} puzzleId
   * @returns {Array<{key: number, state: object}>}
   */
  releasedIn(puzzleId) {
    const here = released.get(puzzleId);
    if (!here) return [];
    return [...here].map(([key, state]) => ({ key, state }));
  },

  /**
   * A built released creature answers to its record again (buildArea).
   * @param {Creature} creature
   * @param {string} puzzleId
   * @param {number} key
   */
  tagReleased(creature, puzzleId, key) {
    creature.releasedAs = { puzzleId, key };
  },

  /**
   * An area is about to be pruned: remember what each of its entities has
   * become (see the header). A creature on the pole is the pole's (its
   * absorb is already remembered; one being let out keeps its release
   * record).
   * @param {Area} area
   */
  snapshot(area) {
    if (!area || !area.entities) return;
    for (const entity of area.entities) {
      if (typeof entity.saveState === 'function' && !entity.held) {
        if (entity.releasedAs) {
          const here = released.get(entity.releasedAs.puzzleId);
          if (here && here.has(entity.releasedAs.key)) {
            here.set(entity.releasedAs.key, entity.saveState());
          }
        } else if (entity.origin && entity.origin.puzzleId === area.id) {
          const { puzzleId, index } = entity.origin;
          if (!states.has(puzzleId)) states.set(puzzleId, new Map());
          states.get(puzzleId).set(index, entity.saveState());
        }
      }
    }
  },

  /** Gate `gateId` of `puzzleId` has opened (Gate.open). */
  noteOpened(puzzleId, gateId) {
    if (puzzleId && gateId) opened.add(`${puzzleId}:${gateId}`);
  },

  /** Has that gate ever opened in this world? */
  hasOpened(puzzleId, gateId) {
    return opened.has(`${puzzleId}:${gateId}`);
  },

  /**
   * A key was taken from a gate whose area is not loaded: it will be built
   * closed, that key missing (Gate.keyTaken).
   * @param {string} face - "<puzzleId>:<gateId>"
   * @param {string} song - the taken creature's (Gate songKey)
   * @param {number} beat - when
   */
  closeGate(face, song, beat) {
    for (const [puzzleId, here] of states) {
      for (const state of here.values()) {
        if (state.gateId && `${puzzleId}:${state.gateId}` === face) {
          state.isOpen = false;
          if (!state.missing || state.missing.length === 0) state.shutBeat = beat;
          state.missing = [...(state.missing || []), song];
        }
      }
    }
  },

  /**
   * Everything remembered, the loaded areas as they are now included, as
   * plain values (core/SaveGame).
   * @param {Iterable<Area>} loadedAreas
   */
  save(loadedAreas) {
    for (const area of loadedAreas) this.snapshot(area);
    const signed = (puzzleId, index) => [index, (signatures.get(puzzleId) || new Map()).get(index)];
    return {
      opened: [...opened],
      states: [...states].map(([id, here]) => [
        id,
        [...here].map(([index, state]) => [...signed(id, index), state]),
      ]),
      absorbed: [...absorbed].map(([id, taken]) => [id, [...taken].map((i) => signed(id, i))]),
      released: [...released].map(([id, here]) => [id, [...here.values()]]),
    };
  },

  /**
   * Remember what `save` returned, before any area of the world is built.
   * Each state goes to the entity it was saved for, wherever the level has it
   * now; one no longer there is dropped. A creature that was TAKEN stays
   * taken even if it was edited since (by its index): it is in a slot, or out
   * elsewhere, and must not stand here too.
   * @param {object} saved
   * @param {Map<string, object>} puzzles - every puzzle it names, as it is now
   */
  restore(saved, puzzles) {
    this.reset();
    for (const key of saved.opened) opened.add(key);
    for (const [id, taken] of saved.absorbed) {
      const { entities } = puzzles.get(id);
      const here = new Set();
      for (const [index, signature] of taken) {
        let at = findEntity(entities, index, signature, here);
        if (at < 0 && entities[index] && entities[index].type === 'creature') at = index;
        if (at >= 0) here.add(at);
      }
      absorbed.set(id, here);
      signatures.set(id, new Map([...here].map((i) => [i, signatureOf(entities[i])])));
    }
    for (const [id, records] of saved.states) {
      const { entities } = puzzles.get(id);
      const here = new Map();
      if (!signatures.has(id)) signatures.set(id, new Map());
      for (const [index, signature, state] of records) {
        const at = findEntity(entities, index, signature, here);
        if (at >= 0) {
          here.set(at, state);
          signatures.get(id).set(at, signature);
        }
      }
      states.set(id, here);
    }
    for (const [id, records] of saved.released) {
      const here = new Map();
      for (const state of records) {
        here.set(nextKey, state);
        nextKey += 1;
      }
      released.set(id, here);
    }
  },

  /** A new world: nothing has happened yet. */
  reset() {
    signatures.clear();
    opened.clear();
    states.clear();
    absorbed.clear();
    released.clear();
  },
};

export default WorldMemory;
