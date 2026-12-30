/**
 * PuzzleValidator
 *
 * Validates an EditorPuzzleModel and returns errors/warnings.
 * Errors block export; warnings flag issues for review.
 */
import { WORLD_SCALE, ELEVATION_HEIGHT } from 'core/constants';
import SongMatcher from 'core/SongMatcher';
import { soundDistance } from 'core/soundPath';
import { rampHighCell } from 'core/rampGeometry';
import { GATE_FACINGS, isValidGateId } from 'editor/util/gateIds';
import { parsePitch, soundingKey } from 'core/pitch';

/** A letter, its accidental (none, #, b, ##, bb) and an octave 0-9. */
function isValidPitch(pitch) {
  const p = parsePitch(pitch);
  return p !== null && p.octave >= 0 && p.octave <= 9;
}
const VALID_LENGTH = /^1\/\d+$/;

const SONG_ENTITY_TYPES = ['creature', 'gate', 'fountain'];

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/** A song's steps, voice after voice, each a list of notes (a chord's all). */
function songSteps(song) {
  const lines = Array.isArray(song) ? [song] : ((song && song.voices) || []).map((v) => v.notes);
  return lines.flatMap((line) =>
    (line || []).map((step) => (Array.isArray(step) ? step : [step]).filter(Boolean))
  );
}

/**
 * The distinct SOUNDING pitches a song contains (flattening voices and
 * chords), each key (core/pitch soundingKey) -> the first spelling met. Used
 * to check solvability: creatures are the only sound sources (the player
 * sings nothing; they carry creatures with the pole and release them
 * elsewhere), so every pitch a gate/fountain requires must be sung by some
 * creature — in any spelling (a creature singing F5 covers a gate's E#5).
 */
function songPitches(song) {
  const pitches = new Map();
  for (const notes of songSteps(song)) {
    for (const note of notes) {
      if (note.pitch && !pitches.has(soundingKey(note.pitch))) {
        pitches.set(soundingKey(note.pitch), note.pitch);
      }
    }
  }
  return pitches;
}

const placed = ({ type, x, y, z }) => ({
  type,
  position: { x: x * WORLD_SCALE, y: (y || 0) * ELEVATION_HEIGHT, z: z * WORLD_SCALE },
});

/**
 * How far apart two entities sound where they start, as the game hears it
 * (core/soundPath: walls between them dampen).
 * @param {{entities: object[]}} area - the level's walls, placed
 */
function distanceBetween(area, a, b) {
  return soundDistance(area, placed(a).position, placed(b).position);
}

/**
 * What stops the game building the level at all: an entity it refuses to
 * construct (the game's own rule — a creature needs notes, a gate or
 * fountain notes or a grand staff's voices: entities/Creature, Gate,
 * Fountain), so Play would only glide in to "Couldn't load". Each names the
 * entity, in model order, so the editor can show it.
 * @param {EditorPuzzleModel} model
 * @returns {{entityId: number, message: string}[]}
 */
export function playBlockers(model) {
  const blockers = [];
  for (const entity of model.getEntities()) {
    if (SONG_ENTITY_TYPES.includes(entity.type)) {
      const { song } = entity.data || {};
      const notes = Array.isArray(song) && song.length > 0;
      const voices =
        entity.type !== 'creature' && song && !Array.isArray(song) && Array.isArray(song.voices);
      if (!notes && !voices) {
        blockers.push({
          entityId: entity.id,
          message: `This ${entity.type} has no song yet, so the game can't start the level`,
        });
      }
    }
  }
  return blockers;
}

/**
 * Validate a puzzle model.
 * @param {EditorPuzzleModel} model
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validatePuzzle(model) {
  const errors = [];
  const warnings = [];
  const entities = model.getEntities();
  // A tile, or the top of a wall a storey below (walkable floor)
  // under the cell a position falls in (a creature may stand off its centre)
  const hasFloorAt = (x, z, y) => model.hasFloor(Math.round(x), y, Math.round(z));

  // --- Errors ---

  // 1. No player spawn, or one with no floor under it
  const spawn = model.getPlayerSpawn();
  if (!spawn) {
    errors.push('No player spawn defined');
  } else if (!hasFloorAt(spawn.x, spawn.z, spawn.y)) {
    errors.push(`Player spawn at (${spawn.x}, ${spawn.z}) E${spawn.y} has no floor under it`);
  }

  for (const entity of entities) {
    // 2. Every entity stands on a floor tile (the editor builds one under
    // anything placed; the floor is only what the designer built)
    if (!hasFloorAt(entity.x, entity.z, entity.y)) {
      errors.push(
        `Entity (${entity.type} id=${entity.id}) at (${entity.x}, ${entity.z}) E${entity.y} has no floor under it`
      );
    }

    // 4-6. Creature / gate / fountain missing song
    if (SONG_ENTITY_TYPES.includes(entity.type)) {
      const { song } = entity.data || {};
      const steps = songSteps(song);
      const who = `${capitalize(entity.type)} (id=${entity.id})`;
      if (steps.length === 0) {
        errors.push(`${who} is missing a song`);
      } else {
        const notes = steps.flat();
        // A song of rests: a doorway's (a face that is always open), else no use
        if (!notes.some((note) => 'pitch' in note) && !entity.data.alwaysOpen) {
          errors.push(`${who} song has no notes, only rests`);
        }
        for (const note of notes) {
          // 7. Invalid pitch (a note without one is a rest)
          if ('pitch' in note && !isValidPitch(note.pitch)) {
            errors.push(`${who} song contains invalid pitch "${note.pitch}"`);
          }
          // 8. Invalid length
          if (!VALID_LENGTH.test(note.length)) {
            errors.push(`${who} song contains invalid length "${note.length}"`);
          }
        }
      }
    }
  }

  // 10. Gate identity + link shape (cross-file link validity — target puzzle/
  // gate existence, reciprocity, tempo match — is checked asynchronously by
  // the portal link UI, not here; this validator is sync and single-file).
  const gateIdCounts = new Map();
  for (const gate of entities.filter((e) => e.type === 'gate')) {
    const { gateId, facing, link } = gate.data || {};
    if (!isValidGateId(gateId)) {
      // Not an error: import/placement auto-assign ids, so this only occurs
      // in hand-built models — and an id-less gate is fine until linked to.
      warnings.push(`Gate (id=${gate.id}) has no stable gate id (auto-assigned on import)`);
    } else {
      gateIdCounts.set(gateId, (gateIdCounts.get(gateId) || 0) + 1);
    }
    if (facing && !GATE_FACINGS.includes(facing)) {
      errors.push(`Gate (id=${gate.id}) has invalid facing "${facing}"`);
    }
    if (link && (!link.puzzleId || !isValidGateId(link.gateId))) {
      errors.push(`Gate (id=${gate.id}) has a malformed link (needs puzzleId and gateId)`);
    }
  }
  for (const [gateId, count] of gateIdCounts) {
    if (count > 1) {
      errors.push(`Duplicate gate id "${gateId}" (${count} gates) — links need unique ids`);
    }
  }

  // 10b. SAME-puzzle links (in-level teleport doors) are fully checkable
  // here, no cross-file trip: the target gate must exist and must not be
  // the gate itself. (Skipped for an unsaved puzzle — no id to match yet.)
  const puzzleId = model.getMetadata().id;
  if (puzzleId) {
    for (const gate of entities.filter((e) => e.type === 'gate')) {
      const { gateId, link } = gate.data || {};
      if (!link || link.puzzleId !== puzzleId) continue;
      if (link.gateId === gateId) {
        errors.push(`Gate "${gateId}" links to itself`);
      } else if (!gateIdCounts.has(link.gateId)) {
        errors.push(
          `Gate "${gateId}" links to "${link.gateId}", which does not exist in this puzzle`
        );
      } else {
        const partner = entities.find(
          (e) => e.type === 'gate' && e.data && e.data.gateId === link.gateId
        );
        const partnerLink = partner && partner.data.link;
        if (!partnerLink || partnerLink.puzzleId !== puzzleId || partnerLink.gateId !== gateId) {
          // Links are bidirectional by design; one-way pairs come from undoing
          // half of a link edit (use Clear Link / relink to repair)
          errors.push(
            `Gate "${gateId}" links to "${link.gateId}", but "${link.gateId}" does not link back`
          );
        } else if (
          JSON.stringify(gate.data.song) !== JSON.stringify(partner.data.song) &&
          gateId < link.gateId // reciprocal pair: report once
        ) {
          // Linked gates are ONE DOOR and must share one song (the pair
          // mirrors its open state at runtime)
          errors.push(
            `Linked gates "${gateId}" and "${link.gateId}" have different songs — ` +
              'a linked pair is one door and must share one song (relink to unify)'
          );
        }
      }
    }
  }

  // 9. Duplicate non-wall entities at same position
  const nonWallEntities = entities.filter((e) => e.type !== 'wall');
  const positionMap = new Map();
  for (const entity of nonWallEntities) {
    const key = `${entity.x},${entity.y},${entity.z}`;
    if (!positionMap.has(key)) {
      positionMap.set(key, []);
    }
    positionMap.get(key).push(entity);
  }
  for (const [key, group] of positionMap) {
    if (group.length > 1) {
      const types = group.map((e) => e.type).join(', ');
      errors.push(`Duplicate non-wall entities at same position (${key}): ${types}`);
    }
  }

  // --- Warnings ---

  const fountains = entities.filter((e) => e.type === 'fountain');
  const gates = entities.filter((e) => e.type === 'gate');
  // An ambient voice is only heard by the player: no gate hears it
  const creatures = entities.filter((e) => e.type === 'creature' && !e.data?.ambient);
  const walls = entities.filter((e) => e.type === 'wall');
  const ramps = entities.filter((e) => e.type === 'ramp');
  const gatesAndFountains = [...gates, ...fountains];
  const area = { entities: walls.map(placed) };

  // 1. Nothing to solve. (Fountains are parked — the levels are a chain of
  // gates and doors — so a level without a fountain is normal; one with
  // neither has nothing for its creatures to open.)
  if (gatesAndFountains.length === 0) {
    warnings.push('Nothing to solve: no gate in this puzzle');
  }

  // 2. Gate with no adjacent walls that can be walked round: floor beside it
  // on both its axes (on a terrace or a bridge the open air closes one off)
  const isOpenAxis = (gate, dx, dz) =>
    [1, -1].some((side) => hasFloorAt(gate.x + side * dx, gate.z + side * dz, gate.y));
  for (const gate of gates) {
    const hasAdjacentWall = walls.some(
      (w) =>
        w.y === gate.y &&
        ((Math.abs(w.x - gate.x) === 1 && w.z === gate.z) ||
          (Math.abs(w.z - gate.z) === 1 && w.x === gate.x))
    );
    if (!hasAdjacentWall && isOpenAxis(gate, 1, 0) && isOpenAxis(gate, 0, 1)) {
      warnings.push(`Gate (id=${gate.id}) has no adjacent wall at elevation ${gate.y}`);
    }
  }

  // Does a target hear, where they start, a voice that sings a pitch it does
  // not want (so nothing completes it until the player moves that voice)?
  const hearsForeignVoice = (target) => {
    const wanted = songPitches(target.data?.song);
    return creatures.some(
      (creature) =>
        distanceBetween(area, creature, target) <= (creature.data?.audibleRange ?? 0) &&
        [...songPitches(creature.data?.song).keys()].some((key) => !wanted.has(key))
    );
  };

  // 3b. Creature that, WHERE IT STARTS, sings a target's exact song within
  // hearing: that gate opens on its own before the player does anything.
  // Legal by design (creatures CAN open targets) and sometimes intended —
  // the player can always carry the creature away with the pole — but more
  // often a layout slip, so it is still flagged.
  for (const creature of creatures) {
    const creatureSong = creature.data?.song;
    const creatureSings = creatureSong && creatureSong.length > 0;
    for (const target of creatureSings ? gatesAndFountains : []) {
      const targetSong = target.data?.song;
      const targetEmpty =
        !targetSong || (Array.isArray(targetSong) ? targetSong.length === 0 : !targetSong.voices);
      if (!targetEmpty) {
        const distance = distanceBetween(area, creature, target);
        const range = creature.data?.audibleRange ?? 0;
        let selfSolves = false;
        try {
          selfSolves =
            distance <= range &&
            SongMatcher.songsMatch(creatureSong, targetSong) &&
            !hearsForeignVoice(target);
        } catch {
          // A malformed song can't self-solve; other checks will flag it.
        }
        if (selfSolves) {
          warnings.push(
            `${capitalize(target.type)} (id=${target.id}) hears creature (id=${
              creature.id
            }) singing its exact song from where it starts — it opens on its own ` +
              'before the player moves anything (fine if intended)'
          );
        }
      }
    }
  }

  // (No "creature's range reaches no gate" warning any more: the player
  // carries creatures to where they are needed, so a creature placed far
  // from every gate is the usual layout, not a mistake.)

  // 6. Gate/fountain target requires a pitch no creature sings. Creatures are
  // the only sound sources (the player carries and releases them, never
  // sings), so an uncovered pitch can never be produced — a strong
  // (harmony-safe) signal the target is unsolvable. A door into another
  // puzzle hears its voices too, which this single-file check can't see; and
  // through such a door a voice may be carried in, so there it says less.
  const creaturePitches = new Set();
  for (const creature of creatures) {
    songPitches(creature.data?.song).forEach((_, key) => creaturePitches.add(key));
  }
  const leadsAway = (gate) => Boolean(gate.data?.link) && gate.data.link.puzzleId !== puzzleId;
  const hasWayIn = gates.some(leadsAway);
  for (const target of gatesAndFountains.filter((t) => !leadsAway(t))) {
    const needed = songPitches(target.data?.song);
    const missing = [...needed]
      .filter(([key]) => !creaturePitches.has(key))
      .map(([, spelling]) => spelling);
    if (needed.size > 0 && missing.length > 0) {
      warnings.push(
        `${capitalize(target.type)} (id=${
          target.id
        }) needs pitch(es) no creature sings (${missing.join(', ')}) — ${
          hasWayIn
            ? 'one that does must be carried in through a door'
            : 'creatures are the only singers, so it may be unsolvable'
        }`
      );
    }
  }

  // 4. Ramp checks: its high end must lead onto floor one storey up (its
  // own cell's floor is checked with every entity's)
  for (const ramp of ramps) {
    const upperElevation = ramp.y + 1;
    const { x: hx, z: hz } = rampHighCell({
      x: ramp.x,
      z: ramp.z,
      direction: ramp.data && ramp.data.direction,
    });
    if (!hasFloorAt(hx, hz, upperElevation)) {
      warnings.push(
        `Ramp (id=${ramp.id}) at (${ramp.x}, ${ramp.z}) leads onto (${hx}, ${hz}), which has no floor at elevation ${upperElevation}`
      );
    }
  }

  return { errors, warnings };
}
