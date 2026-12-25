/**
 * Puzzle Serialization
 *
 * Converts between EditorPuzzleModel (in-memory) and puzzle JSON (file format).
 *
 * Key differences between model and JSON format:
 *  - Model stores all entity-specific data in a flat `data` object
 *  - JSON format places fields differently per entity type:
 *    - Creature: everything (song, interval, audibleRange, phase, drone, ...)
 *      inside `data`
 *    - Gate/Fountain: song (and mode, earRange, turns, ...) at entity root
 *    - Ramp: direction at entity root
 *    - Wall: position only
 *  - NOTHING A LEVEL SAYS IS LOST: a field the editor doesn't know (of the
 *    level, a creature, a gate or a fountain) is kept as read and written
 *    back, 0 and false included. Only the retired ones (RETIRED) are dropped:
 *    `clapDisplacement` (clapping is gone, 2026-11-23) and an older file's
 *    grid (it opens as tiles)
 *  - The floor is `tiles` (core/floorTiles): written packed into rectangles,
 *    no `gridSize`, no `floors`. An older file (no `tiles`) opens as tiles
 *    over its whole grid, its raised floors and its perimeter ring, plus its
 *    perimeter walls as ordinary walls: it saves in the new shape and plays
 *    the same
 */
import EditorPuzzleModel from 'editor/model/EditorPuzzleModel';
import { packTiles, cellsOfRects, legacyCells, legacyPerimeterCells } from 'core/floorTiles';
import { isValidKeySignature } from 'resound-notation/lib/keySignatures';
import { GATE_FACINGS, isValidGateId, nextGateId, usedGateIds } from 'editor/util/gateIds';
import { FACINGS } from 'core/playerView';

/** Level fields with a place of their own in the model. */
const LEVEL_FIELDS = [
  'id',
  'name',
  'difficulty',
  'tempo',
  'keySignature',
  'timeSignature',
  'teaches',
  'playerStart',
  'tiles',
  'entities',
];
/** Fields no level has any more: read past, never written. */
const RETIRED = ['clapDisplacement', 'gridSize', 'floors'];
/** A gate's or fountain's fields the model holds elsewhere or checks. */
const PLACED_FIELDS = ['type', 'position', 'id', 'facing', 'link', 'staffGroups'];

/** `source`'s fields but those named (and the retired ones), undefined left out. */
function fieldsBut(source, names) {
  return Object.fromEntries(
    Object.entries(source || {}).filter(
      ([key, value]) => value !== undefined && !names.includes(key) && !RETIRED.includes(key)
    )
  );
}

/**
 * Serialize an EditorPuzzleModel into a puzzle JSON object.
 * @param {EditorPuzzleModel} model
 * @returns {object} Puzzle JSON conforming to schema
 */
export function serializePuzzle(model) {
  const metadata = model.getMetadata();
  const playerSpawn = model.getPlayerSpawn();
  const entities = model.getEntities();

  const json = {
    id: metadata.id,
    name: metadata.name,
    difficulty: metadata.difficulty,
    tempo: metadata.tempo,
  };

  json.keySignature = metadata.keySignature;
  json.timeSignature = metadata.timeSignature;

  // Key-hint verbs (`teaches`) round-trip untouched — dropping the field
  // once made every hint eligible on hand-edited puzzles (empty array and
  // absent mean different things in-game).
  if (Array.isArray(metadata.teaches)) {
    json.teaches = metadata.teaches;
  }

  // The fields the editor has no controls for (`tempoPath`, ...), as read
  // (none in a level made here)
  Object.assign(json, metadata.extra);

  json.playerStart = playerSpawn
    ? { x: playerSpawn.x, y: playerSpawn.y, z: playerSpawn.z }
    : { x: 0, y: 0, z: 0 };
  // The way it faces, when turned from north (the default: not written)
  if (playerSpawn && playerSpawn.facing) json.playerStart.facing = playerSpawn.facing;

  // The built floor, packed into rectangles per storey
  json.tiles = packTiles(model.getTiles());

  json.entities = entities.map((entity) => serializeEntity(entity));

  return json;
}

/**
 * Serialize a single entity from model format to JSON format.
 * @param {object} entity - Model entity { id, type, x, y, z, data }
 * @returns {object} JSON entity
 */
function serializeEntity(entity) {
  const position = { x: entity.x, y: entity.y, z: entity.z };

  switch (entity.type) {
    case 'creature': {
      const data = Object.fromEntries(
        Object.entries(entity.data).filter(([, value]) => value !== undefined && value !== null)
      );
      return { type: 'creature', position, data };
    }

    case 'gate': {
      // (`alwaysOpen`, `ending`, `mode`, `earRange`, `turns`, ... as read)
      const gateResult = {
        type: 'gate',
        position,
        ...fieldsBut(entity.data, [...PLACED_FIELDS, 'gateId']),
        song: entity.data.song || [],
      };
      // Stable id + doorway facing (always present — assigned on place/import).
      // `id` lets other puzzles reference this gate; `facing` is the doorway
      // plane a portal renders on and the direction a crossing exits toward.
      if (isValidGateId(entity.data.gateId)) gateResult.id = entity.data.gateId;
      if (entity.data.facing) gateResult.facing = entity.data.facing;
      // Cross-puzzle link (portal): this gate is a door into another puzzle.
      // Links are bidirectional — the target puzzle's gate links back here.
      if (entity.data.link && entity.data.link.puzzleId && entity.data.link.gateId) {
        gateResult.link = {
          puzzleId: entity.data.link.puzzleId,
          gateId: entity.data.link.gateId,
        };
      }
      if (entity.data.staffGroups && entity.data.staffGroups.length > 0) {
        gateResult.staffGroups = entity.data.staffGroups;
      }
      return gateResult;
    }

    case 'fountain': {
      const fountainResult = {
        type: 'fountain',
        position,
        ...fieldsBut(entity.data, PLACED_FIELDS),
        song: entity.data.song || [],
      };
      if (entity.data.staffGroups && entity.data.staffGroups.length > 0) {
        fountainResult.staffGroups = entity.data.staffGroups;
      }
      return fountainResult;
    }

    case 'ramp':
      return {
        type: 'ramp',
        position,
        direction: entity.data.direction,
      };

    case 'wall':
      return { type: 'wall', position };

    case 'waystone':
      // Walkable waystone — position only, no song/data (mirrors wall).
      return { type: 'waystone', position };

    default:
      return { type: entity.type, position };
  }
}

/**
 * Deserialize a puzzle JSON object into an EditorPuzzleModel.
 * @param {object} json - Puzzle JSON conforming to schema
 * @returns {EditorPuzzleModel}
 */
export function deserializePuzzle(json) {
  const model = new EditorPuzzleModel();

  // Validate keySignature, fall back to 'C' if invalid or absent
  const keySignature =
    json.keySignature && isValidKeySignature(json.keySignature) ? json.keySignature : 'C';

  // Validate timeSignature: must be null or a 2-element array of positive integers
  let timeSignature = [4, 4];
  if (json.timeSignature === null) {
    timeSignature = null;
  } else if (
    Array.isArray(json.timeSignature) &&
    json.timeSignature.length === 2 &&
    Number.isInteger(json.timeSignature[0]) &&
    Number.isInteger(json.timeSignature[1]) &&
    json.timeSignature[0] > 0 &&
    json.timeSignature[1] > 0
  ) {
    timeSignature = json.timeSignature;
  }

  // Metadata (`extra`: the fields the editor has no controls for, if any)
  const extra = fieldsBut(json, LEVEL_FIELDS);
  model.setMetadata({
    id: json.id,
    name: json.name,
    difficulty: json.difficulty,
    tempo: json.tempo,
    keySignature,
    timeSignature,
    teaches: Array.isArray(json.teaches) ? json.teaches : null,
    extra: Object.keys(extra).length > 0 ? extra : undefined,
  });

  // Player spawn
  if (json.playerStart) {
    const { facing } = json.playerStart;
    model.setPlayerSpawn(
      json.playerStart.x,
      json.playerStart.y,
      json.playerStart.z,
      FACINGS.includes(facing) ? facing : undefined
    );
  }

  // The floor: its tiles, or (an older file) its whole grid, raised floors
  // and the ring its perimeter walls stand on
  const legacy = !Array.isArray(json.tiles) && Number.isInteger(json.gridSize);
  if (Array.isArray(json.tiles)) {
    model.addTiles(cellsOfRects(json.tiles));
  } else if (legacy) {
    model.addTiles(legacyCells(json.gridSize, json.floors));
  }

  // Entities
  const entities = json.entities || [];
  for (const entity of entities) {
    deserializeEntity(model, entity);
  }

  // ...and an older file's perimeter walls, now walls like any other
  if (legacy) {
    for (const cell of legacyPerimeterCells(json.gridSize)) {
      model.addEntity('wall', cell.x, cell.y, cell.z, {});
    }
  }

  assignMissingGateIds(model);

  return model;
}

/**
 * Give every gate that imported without a stable id (hand-authored or
 * pre-portal files) a unique `gate-N` id. Duplicate ids keep the first
 * occurrence and reassign the rest (the validator also flags duplicates).
 * @param {EditorPuzzleModel} model
 */
function assignMissingGateIds(model) {
  const entities = model.getEntities();
  const used = usedGateIds(entities);
  const seen = new Set();
  for (const entity of entities) {
    if (entity.type !== 'gate') continue;
    const current = entity.data.gateId;
    if (isValidGateId(current) && !seen.has(current)) {
      seen.add(current);
      continue;
    }
    const fresh = nextGateId(used);
    used.add(fresh);
    seen.add(fresh);
    model.updateEntity(entity.id, { data: { ...entity.data, gateId: fresh } });
  }
}

/**
 * Deserialize a single JSON entity and add it to the model.
 * Converts from JSON format (type-specific field placement) to model format
 * (all extra data in a flat `data` object).
 * @param {EditorPuzzleModel} model
 * @param {object} entity - JSON entity
 */
function deserializeEntity(model, entity) {
  const { x, y, z } = entity.position;

  switch (entity.type) {
    case 'creature':
      model.addEntity('creature', x, y, z, fieldsBut(entity.data, []));
      break;

    case 'gate': {
      const gateData = fieldsBut(entity, PLACED_FIELDS);
      // Stable id + facing; missing ones are auto-assigned/defaulted by the
      // post-pass in deserializePuzzle (needs the full gate list for uniqueness).
      if (isValidGateId(entity.id)) gateData.gateId = entity.id;
      gateData.facing = GATE_FACINGS.includes(entity.facing) ? entity.facing : 'north';
      if (entity.link && entity.link.puzzleId && entity.link.gateId) {
        gateData.link = { puzzleId: entity.link.puzzleId, gateId: entity.link.gateId };
      }
      if (entity.staffGroups) {
        gateData.staffGroups = entity.staffGroups;
      }
      model.addEntity('gate', x, y, z, gateData);
      break;
    }

    case 'fountain': {
      const fountainData = fieldsBut(entity, PLACED_FIELDS);
      if (entity.staffGroups) {
        fountainData.staffGroups = entity.staffGroups;
      }
      model.addEntity('fountain', x, y, z, fountainData);
      break;
    }

    case 'ramp':
      model.addEntity('ramp', x, y, z, {
        direction: entity.direction,
      });
      break;

    case 'wall':
      model.addEntity('wall', x, y, z, {});
      break;

    case 'cleanser': // its old name (constants ENTITY_TYPE_ALIASES): saved as a waystone
    case 'waystone':
      model.addEntity('waystone', x, y, z, {});
      break;

    default:
      model.addEntity(entity.type, x, y, z, {});
      break;
  }
}
