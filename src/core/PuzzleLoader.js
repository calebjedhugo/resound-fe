import Creature from 'entities/Creature';
import Gate from 'entities/Gate';
import Fountain from 'entities/Fountain';
import Wall from 'entities/Wall';
import Ramp from 'entities/Ramp';
import Floor from 'entities/Floor';
import Waystone from 'entities/Waystone';
import { WORLD_SCALE, ELEVATION_HEIGHT, entityTypeOf } from 'core/constants';
import Area from 'core/Area';
import AudioPrewarm from 'core/AudioPrewarm';
import WorldMemory from 'core/WorldMemory';
import ElevationGrid from 'core/ElevationGrid';
import { tileCellsOf } from 'core/floorTiles';
import sharedWalls, { linkedPuzzles } from 'core/sharedWalls';
import runInIdleSlices from 'core/idleSlices';
import { spawnEye, spawnYaw, START_PITCH } from 'core/playerView';
import NotationDisplay from 'ui/NotationDisplay';
import { isValidKeySignature } from 'resound-notation/lib/keySignatures';
import { syncCameraToPlayer } from 'resoundModules/playerControls/motion/motion';

// Puzzle files fetched for the current world: id -> promise of the validated
// JSON. A world loads the same files again and again — every crossing loads
// the new neighbors, usually areas pruned a few crossings back — and a
// crossing can race a neighbor load still in flight; both now share one
// request. Cleared at every world entry (clearCache, main.js startPuzzle):
// the editor saves puzzles through /api/puzzles while a game tab stays
// open, and a new world must start from the files as they are now.
const fetched = new Map();

// A minor key's relative major: the same signature, a name the engraver knows
const RELATIVE_MAJOR = {
  A: 'C',
  E: 'G',
  B: 'D',
  'F#': 'A',
  'C#': 'E',
  'G#': 'B',
  'D#': 'F#',
  'A#': 'C#',
  D: 'F',
  G: 'Bb',
  C: 'Eb',
  F: 'Ab',
  Bb: 'Db',
  Eb: 'Gb',
  Ab: 'Cb',
};

/**
 * A key name resound-notation can engrave: valid names unchanged, 'X major'
 * as X, 'X minor' / 'Xm' as its relative major, anything else C (as the
 * editor reads an unknown key on import).
 */
function engravableKey(key) {
  const name = key.trim();
  if (isValidKeySignature(name)) return name;
  const major = name.match(/^([A-G][#b]?)\s*(?:major|maj)$/i);
  if (major && isValidKeySignature(major[1])) return major[1];
  const minor = name.match(/^([A-G][#b]?)\s*(?:minor|min|m)$/);
  if (minor && RELATIVE_MAJOR[minor[1]]) return RELATIVE_MAJOR[minor[1]];
  return 'C';
}

// How far (cells) a remembered creature may be from the floor it is moved to
const STANDING_SEARCH = 8;

const SINGERS = ['creature', 'gate', 'fountain'];

/** Is it a creature, gate or fountain with no song at all? */
function isUnsung({ type, song, data }) {
  if (!SINGERS.includes(type)) return false;
  const written = type === 'creature' ? data && data.song : song;
  if (written && !Array.isArray(written) && Array.isArray(written.voices)) {
    return !written.voices.some((voice) => voice && voice.notes && voice.notes.length > 0);
  }
  return !Array.isArray(written) || written.length === 0;
}

/**
 * Where a remembered creature stands: where it stood, unless the level was
 * edited since (a saved game, core/SaveGame) and that floor is gone or
 * walled over; then the middle of the nearest open floor of its storey. A
 * level nobody edited never moves one.
 */
function standingSpot(position, grid, walls) {
  const storey = Math.round(position.y / ELEVATION_HEIGHT);
  const open = (x, z) =>
    grid.inBounds(x, z) &&
    grid.getLevelsAt(x, z).includes(storey) &&
    !walls.some((wall) => wall.x === x && wall.z === z && wall.y === storey);
  const { x, z } = grid.worldToGrid(position.x, position.z);
  if (open(x, z) || grid.getRamp(x, z)) return { ...position };
  let nearest = null;
  for (let i = x - STANDING_SEARCH; i <= x + STANDING_SEARCH; i++) {
    for (let k = z - STANDING_SEARCH; k <= z + STANDING_SEARCH; k++) {
      const far = Math.hypot(i * WORLD_SCALE - position.x, k * WORLD_SCALE - position.z);
      if ((!nearest || far < nearest.far) && open(i, k)) nearest = { i, k, far };
    }
  }
  if (!nearest) return { ...position };
  return { ...position, x: nearest.i * WORLD_SCALE, z: nearest.k * WORLD_SCALE };
}

class PuzzleLoader {
  /**
   * Fetch and validate a puzzle file, once per world (see `fetched`). Each
   * call resolves to its OWN copy, as a fresh fetch did: areas built from
   * the same file never share data. A failed load is not remembered.
   * @returns {Promise<object>} validated puzzle JSON
   */
  static async load(puzzleId) {
    const puzzle = await this._written(puzzleId);
    // The walls its doors share with the puzzles they lead to (one that
    // cannot be had shares none)
    const ids = linkedPuzzles(puzzle);
    const linked = await Promise.all(ids.map((id) => this._written(id).catch(() => null)));
    const own = JSON.parse(JSON.stringify(puzzle));
    own.entities.push(...sharedWalls(puzzle, (id) => linked[ids.indexOf(id)]));
    return own;
  }

  /** A puzzle as its file has it, fetched once per world: read, never changed. */
  static _written(puzzleId) {
    let pending = fetched.get(puzzleId);
    if (!pending) {
      pending = this._fetch(puzzleId);
      fetched.set(puzzleId, pending);
      pending.catch(() => {
        if (fetched.get(puzzleId) === pending) fetched.delete(puzzleId);
      });
    }
    return pending;
  }

  /** Forget every fetched puzzle file (a new world re-reads them). */
  static clearCache() {
    fetched.clear();
  }

  static async _fetch(puzzleId) {
    try {
      const response = await fetch(`/puzzles/${puzzleId}.json`);
      if (!response.ok) {
        throw new Error(`Failed to load puzzle ${puzzleId}: ${response.statusText}`);
      }
      const data = await response.json();
      return this.validate(data);
    } catch (error) {
      console.error('Error loading puzzle:', error);
      throw error;
    }
  }

  static validate(puzzleData) {
    // Basic validation
    if (!puzzleData.id) throw new Error('Puzzle missing id');
    if (!puzzleData.name) throw new Error('Puzzle missing name');
    if (!puzzleData.difficulty) throw new Error('Puzzle missing difficulty');
    // A level built from floor tiles has no grid; an older one is its grid
    if (puzzleData.tiles !== undefined) {
      const rects = puzzleData.tiles;
      const valid =
        Array.isArray(rects) &&
        rects.every(
          (r) =>
            r &&
            ['x1', 'z1', 'x2', 'z2'].every((k) => Number.isInteger(r[k])) &&
            Number.isInteger(r.elevation ?? 0)
        );
      if (!valid) throw new Error('Puzzle tiles must be an array of {elevation, x1, z1, x2, z2}');
    } else if (!puzzleData.gridSize) {
      throw new Error('Puzzle missing gridSize');
    }
    if (!puzzleData.playerStart) throw new Error('Puzzle missing playerStart');
    if (!Array.isArray(puzzleData.entities)) throw new Error('Puzzle entities must be an array');
    if (
      puzzleData.teaches !== undefined &&
      (!Array.isArray(puzzleData.teaches) || puzzleData.teaches.some((t) => typeof t !== 'string'))
    ) {
      throw new Error('Puzzle teaches must be an array of hint ids');
    }

    return this.normalize(puzzleData);
  }

  /**
   * Give every entity its type's current name, in place (an old `cleanser`
   * is a `waystone`: constants ENTITY_TYPE_ALIASES), so nothing past the
   * loader ever sees a retired name. Idempotent.
   * @returns {object} puzzleData
   */
  static normalize(puzzleData) {
    for (const entity of puzzleData.entities || []) {
      entity.type = entityTypeOf(entity.type);
    }
    // Staff metadata the editor draws but the game's engraver cannot: a
    // string metre ('4/4' made renderWidth NaN) and a key resound-notation
    // does not know ('C# minor': it knows major tonics only). Either one
    // left every gate in the level without a staff in play.
    const metre = puzzleData.timeSignature;
    if (typeof metre === 'string') {
      const m = metre.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
      if (m) puzzleData.timeSignature = [Number(m[1]), Number(m[2])];
    }
    if (typeof puzzleData.keySignature === 'string') {
      puzzleData.keySignature = engravableKey(puzzleData.keySignature);
    }
    return puzzleData;
  }

  /**
   * World-space positions of the auto-generated perimeter walls: rows/cols
   * -1 and gridSize, just OUTSIDE the grid so every grid cell is playable
   * (walls on edge cells used to trap entities placed there). Shared with
   * the portal view so a neighbor seen through a doorway has its walls.
   */
  static perimeterWallPositions(gridSize) {
    return Wall.perimeterPositions(gridSize);
  }

  /**
   * Build a fully-populated LIVE Area from validated puzzle JSON (portal
   * stage 3). No global side effects: the caller (PortalManager, which owns
   * the set of loaded areas) decides whether this area is the player's or a
   * neighbor simulating behind a doorway. Player placement is separate —
   * see placePlayerAtStart.
   * @returns {Area}
   */
  static buildArea(puzzleData) {
    this.normalize(puzzleData);
    const area = new Area(puzzleData);
    const { entityManager } = area;

    // Build elevation grid: exactly the floor tiles the designer built, or
    // (an older level, no `tiles`) the whole grid plus its raised floors
    const tiles = tileCellsOf(puzzleData);
    let elevationGrid;
    if (tiles) {
      elevationGrid = ElevationGrid.fromTiles(tiles);
    } else {
      elevationGrid = new ElevationGrid(puzzleData.gridSize);
      elevationGrid.applyFloors(puzzleData.floors || []);
    }
    area.elevationGrid = elevationGrid;

    // The whole floor (ground, raised storeys, their cliff edges) is one
    // mesh, lit by the area's creatures. A cliff edge is any storey edge
    // you can't walk on past: not where storeys meet, nor a ramp's ends,
    // nor a wall's foot
    const ramps = puzzleData.entities
      .filter((e) => e.type === 'ramp')
      .map((e) => ({ ...e.position, direction: e.direction || 'north' }));
    const walls = puzzleData.entities.filter((e) => e.type === 'wall').map((e) => e.position);
    // A tile-built level walks on its walls' tops: a wall at storey N is
    // floor at N + 1 (an older level's walls, its perimeter's included, are not)
    if (tiles) elevationGrid.addWallTops(walls);
    const floor = new Floor(puzzleData.gridSize, tiles ? [] : puzzleData.floors || [], {
      light: area.light,
      tiles,
      elevationGrid,
      ramps,
      walls,
    });
    entityManager.add(floor);

    // Static-wall batching: an area's walls are identical immovable boxes,
    // but each one as its own THREE.Mesh made long sightlines submit
    // hundreds of draw calls (387 walls ≈ 11.7ms/frame in poc-return,
    // multiplied by every open portal pass — profiled 2026-07-16). So EVERY
    // wall is an instance of ONE InstancedMesh, added to the group below; a
    // door pass hides its eye-side walls per instance (Area.hideWalls).
    // Walls near doors used to stay meshes of their own for that: 74 of The
    // Star's 106, ~110 draws a frame with every door open (2026-11-22).
    const wallPositions = [];
    const addWall = (position) => {
      entityManager.add(new Wall(position, { batched: true }));
      wallPositions.push(position);
    };

    // An older level is walled in just outside its grid; a tile-built one
    // has only the walls its designer placed (its floor's edge stops you)
    if (!tiles) {
      for (const position of this.perimeterWallPositions(puzzleData.gridSize)) {
        addWall(position);
      }
    }

    // Create entities
    puzzleData.entities.forEach((entityData, index) => {
      let entity = null;

      // Scale the position from grid coordinates to world coordinates
      const scaledPosition = {
        x: entityData.position.x * WORLD_SCALE,
        y: entityData.position.y * ELEVATION_HEIGHT,
        z: entityData.position.z * WORLD_SCALE,
      };

      // What it had become when this area was last pruned (core/WorldMemory)
      const saved = WorldMemory.stateOf(puzzleData.id, index);

      // Placed in the editor, and not given a song yet: a level goes on
      // without the creature, and nothing opens the gate (or the fountain)
      const unsung = isUnsung(entityData);
      if (unsung) {
        const { x, z } = entityData.position;
        console.warn(`${puzzleData.id}: the ${entityData.type} at (${x}, ${z}) has no song`);
        area.unsung.push(entityData.type);
      }

      try {
        switch (entityData.type) {
          case 'creature':
            if (unsung) break;
            // One the pole has taken stays taken; one remembered is built
            // where it stood, singing on its own phase, in its own voice
            if (!WorldMemory.isAbsorbed(puzzleData.id, index)) {
              entity = saved
                ? new Creature(standingSpot(saved.position, elevationGrid, walls), {
                    ...entityData.data,
                    ...saved.spec,
                  })
                : new Creature(scaledPosition, entityData.data || {});
            }
            break;
          case 'gate':
            entity = new Gate(scaledPosition, {
              song: unsung ? [{ length: '1/1' }] : entityData.song,
              timeSignature: puzzleData.timeSignature,
              keySignature: puzzleData.keySignature,
              // Portal identity: stable id, doorway facing, and (optionally)
              // the cross-puzzle link this gate is a door to
              id: entityData.id,
              facing: entityData.facing,
              link: entityData.link,
              // Permanently-open face (one-way doors / escape hatches)
              alwaysOpen: entityData.alwaysOpen,
              // A door pair that turns the player (both faces say so)
              turns: entityData.turns,
              // Arrival here ends the demo (thanks-for-playing overlay)
              ending: entityData.ending,
              // 'chord': judged by what sounds together; else timed
              mode: entityData.mode,
              // It hears only this near itself (world units)
              earRange: entityData.earRange,
              gridPosition: entityData.position,
            });
            break;
          case 'fountain':
            entity = new Fountain(scaledPosition, {
              song: unsung ? [{ length: '1/1' }] : entityData.song,
              timeSignature: puzzleData.timeSignature,
              keySignature: puzzleData.keySignature,
            });
            break;
          case 'wall':
            addWall(scaledPosition);
            break;
          case 'waystone':
            entity = new Waystone(scaledPosition, entityData.data || {});
            break;
          case 'ramp':
            entity = new Ramp(scaledPosition, {
              direction: entityData.direction,
            });
            elevationGrid.registerRamp(entityData.position.x, entityData.position.z, entity);
            break;
          default:
            console.warn(`Unknown entity type: ${entityData.type}`);
        }
      } catch (error) {
        const { x, z } = entityData.position;
        throw new Error(`${entityData.type} at (${x}, ${z}): ${error.message}`);
      }

      if (entity) {
        WorldMemory.tagOrigin(entity, puzzleData.id, index, entityData);
        if (saved && typeof entity.restoreState === 'function') entity.restoreState(saved);
        entityManager.add(entity);
      }
    });

    // ...and every creature the pole let out here lives here again, where it
    // stood when the area was last pruned
    for (const { key, state } of WorldMemory.releasedIn(puzzleData.id)) {
      const spot = standingSpot(state.position, elevationGrid, walls);
      const creature = new Creature(spot, state.spec);
      creature.restoreState(state);
      WorldMemory.tagReleased(creature, puzzleData.id, key);
      entityManager.add(creature);
    }

    if (wallPositions.length > 0) {
      // This area's own wall material: lit by its creatures, hidden per
      // pass by its doors (and freed with it: Area.dispose)
      const material = Wall.createBatchMaterial(area.light);
      area.ownedMaterials.push(material);
      // A tile-built level's Floor draws the wall tops (walkable floor)
      area.setStaticWalls(Wall.buildBatch(wallPositions, material, { floorTops: Boolean(tiles) }));
    }

    // Its creatures' voices, built in idle time
    AudioPrewarm.warmArea(area);

    return area;
  }

  /**
   * buildArea for an area not needed this instant (a neighbor loading
   * behind a doorway), without one long task: The Star took 23-29 ms in
   * one go, 26 of it engraving staves (measured 2026-10-17). First every
   * staff its gates and fountains show is engraved in idle slices
   * (NotationDisplay.prepare — shared, so a staff another area already
   * shows costs nothing), then the area assembles in ONE short idle task.
   * Assembly stays atomic on purpose: entities register with
   * ListeningManager and read the world clock as they are constructed, so
   * a half-built area would already hear notes and keep time. The promise
   * resolves inside that same task, so a caller registering the area in
   * `then` has it fully live before the next frame — never partially.
   * @param {object} puzzleData - validated puzzle JSON
   * @param {() => boolean} [stillWanted] - checked before every slice; once
   *   false the build stops (the world moved on) and resolves null
   * @returns {Promise<?Area>}
   */
  static async buildAreaWhenIdle(puzzleData, stillWanted = () => true) {
    const releases = [];
    try {
      // Exactly the staves buildArea's gates and fountains will ask for
      const engraveSteps = puzzleData.entities
        .filter((e) => (e.type === 'gate' || e.type === 'fountain') && e.song)
        .map((e) => () => {
          releases.push(
            NotationDisplay.prepare({
              song: e.song,
              timeSignature: puzzleData.timeSignature,
              keySignature: puzzleData.keySignature,
            })
          );
        });
      if (!(await runInIdleSlices(engraveSteps, stillWanted))) return null;

      let area = null;
      const assemble = () => {
        area = this.buildArea(puzzleData);
      };
      return (await runInIdleSlices([assemble], stillWanted)) ? area : null;
    } finally {
      // The area's own displays hold its staves now (or nobody needs them)
      for (const release of releases) release();
    }
  }

  /**
   * Put the player at a puzzle's start position (scaled, with eye height
   * above floor) and sync the camera. Used on world entry — doorway
   * crossings place the player at the partner gate instead.
   */
  static placePlayerAtStart(puzzleData, gameState) {
    // The eye at the spawn (core/playerView: the editor's Play glides onto it)
    gameState.player.position = spawnEye(puzzleData.playerStart);
    gameState.player.elevation = puzzleData.playerStart.y;
    // Looking the way the spawn faces, level
    if (gameState.camera) {
      gameState.camera.viewCenter = [spawnYaw(puzzleData.playerStart), START_PITCH];
    }
    syncCameraToPlayer(gameState.player.position);
  }

  static async loadPuzzleList() {
    try {
      const response = await fetch('/puzzles/manifest.json');
      if (!response.ok) {
        throw new Error(`Failed to load puzzle manifest: ${response.statusText}`);
      }
      const data = await response.json();
      return data.puzzles;
    } catch (error) {
      console.error('Error loading puzzle list:', error);
      // Fallback to empty list
      return [];
    }
  }
}

export default PuzzleLoader;
