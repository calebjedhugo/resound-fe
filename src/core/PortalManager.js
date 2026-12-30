/**
 * PortalManager — the world orchestrator for cross-puzzle gate links.
 *
 * Linked puzzles are ONE WORLD made of live areas (core/Area). The player
 * stands in the ACTIVE area; every puzzle adjacent through a linked gate is
 * loaded as a FULLY LIVE neighbor — its creatures move, sing, and are
 * audible through the doorway (portal stage 3). This manager owns:
 *
 * - Area lifecycle: the active area plus link-depth-1 neighbors, loaded as
 *   live Areas the moment their JSON arrives, pruned when no longer
 *   adjacent. A puzzle may have several linked gates — any number of
 *   neighbors can be loaded at once.
 * - Crossing: stepping INTO an open linked gate's cell commits AT ONCE
 *   (ruled 2026-07-09): the active pointer swaps to the partner's area and
 *   the player stands in the partner's cell at the same offset — they are
 *   IN the new space, and every exit is plain walking against the
 *   destination's real geometry, but for the side they came in by: it still
 *   shows the area they left, and a step across it goes back (stepBack). No
 *   rebuild, so the neighbor keeps exactly the state seen through the
 *   doorway; the tape (its held creatures) persists (one world), and the world CLOCK persists
 *   too (one clock).
 * - See-through rendering (stage 2): each open linked gate draws the LIVE
 *   neighbor scene through its doorway face (core/PortalView).
 * - The doorway sound model (stage 3): sound crosses a seam with effective
 *   distance = listener->gate + partner-gate->source, respecting the
 *   SOURCE's audible range; a CLOSED door leaks with an extra distance
 *   penalty (CLOSED_DOOR_LEAK_DISTANCE). Transmission is symmetric. Routing
 *   is installed into ListeningManager; creature harmony forces pull/push
 *   toward the doorway via seamSourcesFor.
 * - One door, two faces: a linked gate pair shares its song and its open
 *   state — while one face is held open by a performance, the partner face
 *   is held open too (Gate.holdOpenMirrored). Both faces hear both areas
 *   (via the seam), so a song can be completed by singing on both sides.
 * - Tempo gradient: one world clock, tempo owned by the active area; near a
 *   door whose neighbor runs a different tempo, the clock blends toward it
 *   (up to the midpoint AT the door), so tempo is continuous across a
 *   crossing. Mismatched links already draw an editor warning.
 */
import * as THREE from 'three';
import PuzzleLoader from 'core/PuzzleLoader';
import PortalView from 'core/PortalView';
import ListeningManager from 'core/ListeningManager';
import AudioPrewarm from 'core/AudioPrewarm';
import WorldMemory from 'core/WorldMemory';
import gameState from 'core/GameState';
import CameraController from 'core/CameraController';
import isSounding from 'core/sounding';
import memoizeOnEntityList from 'core/entityListMemo';
import {
  WORLD_SCALE,
  ELEVATION_HEIGHT,
  CLOSED_DOOR_LEAK_DISTANCE,
  DEFAULT_CREATURE_SIZE,
  DOORWAY_COMMIT_DEPTH,
  PLAYER_COLLISION_RADIUS,
  EYE_HEIGHT,
} from 'core/constants';
import {
  FACING_VECTORS,
  OPPOSITE_FACING,
  DOORWAY_OFFSET,
  PANEL_EPSILON,
  clipQuad,
  sphereInPlanes,
  viewPlanes,
  portalMapping,
} from 'core/portalMath';
import { soundDistance } from 'core/soundPath';
import { NO_CLIP_PLANES, createSceneTarget } from 'core/passContext';
import { updateSceneMatrices } from 'core/sceneMatrices';
import runInIdleSlices from 'core/idleSlices';
import { WAYSTONE_GOLD } from 'entities/EntityLook';
import { syncCameraToPlayer } from 'resoundModules/playerControls/motion/motion';

// How far past the screen's edges a door seen through a door still counts as
// in sight (radians: its picture is drawn in the frame that shows it)
const SEAM_SLACK = 0.02;

// In a doorway they came through, the player is back in the area they left
// once a step would bring them this close to the side they came in by: their
// body still clear of whatever stands behind it...
const DOORWAY_BACK_DEPTH = PLAYER_COLLISION_RADIUS + 0.005;
// ...and through again once this far in from it. (A crossing lands them
// PLAYER_COLLISION_RADIUS + LANDING_CLEARANCE in at least: apart, so the edge of a step
// never flickers the world.)
// How far clear of the destination cell's sides a crossing leaves the body
const LANDING_CLEARANCE = 0.01;
const DOORWAY_GO_ON_DEPTH = PLAYER_COLLISION_RADIUS + 0.25;

const NO_FACES = new Set();

// Stable empty list for the common no-seam case (avoids per-frame garbage)
const NO_SOURCES = Object.freeze([]);

// A door's four faces, in one fixed order
const FACINGS = Object.freeze(Object.keys(FACING_VECTORS));

// The pose a straight-on warm-up eye looks with, per face: level, straight
// at the panel (along -outward). Its lens is the player camera's.
const WARM_UP_TURN = Object.freeze(
  Object.fromEntries(
    FACINGS.map((f) => {
      const yaw = Math.atan2(FACING_VECTORS[f].x, FACING_VECTORS[f].z);
      return [f, Object.freeze({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })];
    })
  )
);

// A face's panel plane, out from the gate center (the cell's far face for
// that approach)
const PANEL_PLANE = DOORWAY_OFFSET - PANEL_EPSILON;

// A mirror-sweep sight's region: its pyramid's four sides, the pass
// camera's near plane and the doorway clip (PortalView.sightPlanes)
const SIGHT_PLANES = 6;

// A sight through all of a panel (quad coordinates)
const WHOLE_PANEL = Object.freeze({ u0: 0, u1: 1, v0: 0, v1: 1 });

/**
 * `rect` (quad coordinates) grown by `margin` on every side into `out` —
 * past the quad's edges where it reaches them (pyramidPlanes extrapolates).
 */
function reachPast(out, rect, margin) {
  out.u0 = rect.u0 - margin;
  out.u1 = rect.u1 + margin;
  out.v0 = rect.v0 - margin;
  out.v1 = rect.v1 + margin;
}

// Every panel of a door lies within this distance of its cell's center
const CELL_REACH = (WORLD_SCALE * Math.sqrt(3)) / 2;

// Where a neighbour's warm-up draws look from (PortalManager._warmPieces):
// a pass leaves out every staff plane it sees from behind (NotationDisplay),
// and every plane faces along x or z, so between these two each draws once
const WARM_EYES = Object.freeze([
  Object.freeze({ x: 1e3, y: 0, z: 1e3 }),
  Object.freeze({ x: -1e3, y: 0, z: -1e3 }),
]);

/** How far an eye moved from `a` to `b` (summed over the axes). */
function stepBetween(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z);
}

// Who drew what a face shows, when it was not an exterior pass's own eye
// (that eye object itself is recorded): see _restsThisFrame
const MIRROR_WRITER = 'mirror';

/** The waystone standing exactly on `gate`'s cell in `area`, if any. */
function waystoneAtGate(area, gate) {
  return area.entityManager
    .getByType('waystone')
    .find(
      (c) =>
        Math.abs(c.position.x - gate.position.x) < 0.01 &&
        Math.abs(c.position.y - gate.position.y) < 0.01 &&
        Math.abs(c.position.z - gate.position.z) < 0.01
    );
}

// The pulse glides: at most this fraction of itself per beat, and a move of
// more than this wakes the gates that hear it (_wakeOnPulseMove)
const TEMPO_SLEW = 0.1;

// Clockwise
const FACING_ORDER = ['north', 'east', 'south', 'west'];

/**
 * The quarter turns (clockwise) a door pair makes: what carries the way into
 * `gate` (against its facing) onto `partner`'s facing. Only where BOTH faces
 * say `turns` (older levels pair faces of any facings: walked straight
 * through), else 0.
 */
export function doorTurn(gate, partner) {
  if (!gate.turns || !partner.turns) return 0;
  const a = FACING_ORDER.indexOf(OPPOSITE_FACING[gate.facing]);
  const b = FACING_ORDER.indexOf(partner.facing);
  if (a < 0 || b < 0) return 0;
  return (b - a + 4) % 4;
}

const linkedGatesOf = memoizeOnEntityList((entities) =>
  entities.filter((e) => e.type === 'gate' && e.link && e.link.puzzleId)
);

/**
 * A linked pair as AreaLight.joinDoors reads it. Its cell has a near and a
 * far side only when each face's far side is where the other looks out
 * (portalMapping): an unflagged pair sharing the editor's default facing maps
 * by translation, and is mixed evenly instead.
 */
function doorCell(gate, partner, light) {
  const turn = doorTurn(gate, partner);
  const { theta } = turn
    ? portalMapping(gate.position, gate.facing, partner.position, partner.facing)
    : { theta: 0 };
  const sided = turnedFacing(OPPOSITE_FACING[gate.facing], turn) === partner.facing;
  const out = sided ? FACING_VECTORS[gate.facing] : { x: 0, z: 0 };
  return {
    gate,
    partner,
    light,
    cos: Math.cos(theta),
    sin: Math.sin(theta),
    outX: out.x,
    outZ: out.z,
  };
}

/** The side of a cell (a facing) the offset (x, z) from its centre lies toward. */
function sideOf({ x, z }) {
  if (Math.abs(x) > Math.abs(z)) return x > 0 ? 'east' : 'west';
  return z > 0 ? 'south' : 'north';
}

/** `facing` after `turn` clockwise quarter turns. */
export function turnedFacing(facing, turn) {
  const i = FACING_ORDER.indexOf(facing);
  return i < 0 || !turn ? facing : FACING_ORDER[(i + turn) % 4];
}

/** The yaw change (radians) of walking through a pair that turns (portalMapping's). */
function turnAngle(gateFacing, partnerFacing) {
  const os = FACING_VECTORS[gateFacing];
  const op = FACING_VECTORS[partnerFacing];
  return Math.atan2(op.x, op.z) - Math.atan2(-os.x, -os.z);
}
/**
 * The pulse at a world position of an area: its `tempoPath` ([{at: [x, z],
 * tempo}, ...], cells: a polyline, the tempo interpolated geometrically along
 * the segment nearest the position, clamped at its ends), or its `tempo`.
 */
export function tempoAt(area, pos) {
  const puzzle = area && area.puzzle;
  const base = (puzzle && puzzle.tempo) || 120;
  const path = puzzle && Array.isArray(puzzle.tempoPath) ? puzzle.tempoPath : null;
  if (!path || path.length === 0 || !pos) return base;
  if (path.length === 1) return path[0].tempo;
  const px = pos.x / WORLD_SCALE;
  const pz = pos.z / WORLD_SCALE;
  let best = Infinity;
  let tempo = base;
  for (let i = 0; i + 1 < path.length; i += 1) {
    const [ax, az] = path[i].at;
    const [bx, bz] = path[i + 1].at;
    const vx = bx - ax;
    const vz = bz - az;
    const len2 = vx * vx + vz * vz;
    const u = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2)) : 0;
    const d = Math.hypot(ax + u * vx - px, az + u * vz - pz);
    if (d < best - 1e-9) {
      best = d;
      tempo = path[i].tempo * (path[i + 1].tempo / path[i].tempo) ** u;
    }
  }
  return tempo;
}

/**
 * How far the pulse at `pos` (world) leans toward the area across door face
 * `gate`, 0..1: half at the centre plane of its cell, falling to 0 over
 * `radius` into its own room, rising past half behind the centre (mirrored
 * about the cell's back edge). A crossing maps an offset in one cell to the
 * mirrored one in the partner's, so the two faces' blends there add up to 1:
 * the pulse is the same on both sides.
 * In the face's frame: s along its facing from the centre plane, l across it.
 * @returns {number}
 */
export function doorBlend(gate, pos, radius) {
  const v = FACING_VECTORS[gate.facing] || FACING_VECTORS.north;
  const half = WORLD_SCALE / 2;
  const dx = pos.x - gate.position.x;
  const dz = pos.z - gate.position.z;
  const s = dx * v.x + dz * v.z;
  const l = Math.abs(dx * -v.z + dz * v.x);
  const a = s >= -half ? s : -2 * half - s;
  const e = Math.max(0, l - half);
  const d = a >= 0 ? Math.hypot(a, e) : a + e;
  return 0.5 * Math.max(0, Math.min(2, 1 - d / radius));
}

class PortalManager {
  constructor() {
    this._mainScene = null;
    this._activeArea = null;
    this._areas = new Map(); // puzzleId -> live Area (includes the active one)
    // puzzleId -> an Area only LOOKED at: the far side of a neighbour's open
    // door, seen through an open door of ours (_loadScenery). Never in
    // _areas: nothing in it is simulated, heard, judged or saved
    this._scenery = new Map();
    this._sceneryLoading = new Set();
    this._neighborsLoading = new Set();
    this._doorCells = new WeakMap(); // gate -> its pair's (_joinDoorCells)
    this._joinedDoors = []; // scratch
    // Pictures of the player's screen for the panels near them, one a panel
    // a frame (_nextScreenTarget)
    this._screenTargets = [];
    this._screenSize = new THREE.Vector2(); // scratch
    this._screenTargetsUsed = 0;
    this._sceneryWait = 0; // updates until the next look for doors opened since
    this._doors = []; // one entry per linked gate PAIR with both areas loaded
    this._doorOf = new Map(); // gate -> its entry in _doors
    this._linkedGates = []; // active area's linked gates (crossing + views)
    // Visual-only clones of a waystone sitting under a door's PARTNER face
    // (see _rebuildTileMirrors): { mesh, group } pairs, rebuilt with doors
    this._tileMirrors = [];
    // Areas pinned live beyond the link-adjacency rule, each with how many
    // hold it — the deployed waystone gate retains its destination so the
    // pad's see-through view has a live scene to render, and its own area so
    // it is never pruned away (core/DeployManager). The two may be one.
    this._retained = new Map();
    // gate -> Map<facing, PortalView> (all four faces of an open door) or
    // null once the link proves dangling (the gate stays an ordinary gate).
    // A view lives as long as BOTH its areas stay loaded: a crossing hides
    // and retargets views, it never rebuilds them (_retargetViews)
    this._views = new Map();
    // gate -> facings whose adjacent cell holds no wall (static per area,
    // computed lazily; drives the shared-clip approach axis)
    this._openFacingsByGate = new WeakMap();
    // Faces waiting for their first write (_flushWarmUps): born this pass,
    // or of a door the pass that made them didn't draw
    this._newViews = [];
    // Frame counter for face freshness: a face nobody's eye renders still
    // shows in other portals' mirrors, and must not freeze in time. One per
    // REAL frame (renderPortals) — the waystone gate's mapped-eye pre-pass
    // runs inside the frame and never counts one.
    this._frameId = 0;
    // One per run of door passes (an eye's player faces + its mirror sweep):
    // which faces THIS eye already drew (view._playerFresh)
    this._passId = 0;
    // Did any eye's door pass draw a face this frame (the waystone gate's
    // pre-pass included)? Without one, the stale rotor has no viewer
    this._panelDrawn = false;
    // The player camera (once one with a pose has rendered): the lens that
    // warm-up and mirror eyes size their targets with (PortalView.footprint)
    this._playerCamera = null;
    // Where the player camera looked last frame, and how far its view has
    // been turning (radians, settling: _noteTurn) — how wide the mirror
    // sweep's seed sights reach past the screen (SIGHT_SLACK)
    this._lastLook = null;
    this._lookTurn = 0;
    // Next small-panel beat to hand out (_restsThisFrame)
    this._nextBeat = 0;
    // Faces the last mirror sweep reached but its cap left out -> their
    // share of the screen (the stale rotor serves them first)
    this._sweepOverflow = new Map();
    // The last frame a mirror sweep stopped short of walking every chain
    // (a cap): until a frame after it, faces outside every sight may still
    // show somewhere (see _refreshStaleFaces). Each face in a sight notes
    // the frame (view._sightFrame)
    this._sightsCut = 0;
    // Mirror-sweep scratch, reused every sweep: the faces it schedules, its
    // sights (_takeSight) and the screen's edges (viewPlanes)
    this._sweepScheduled = new Map();
    this._sightPool = [];
    this._sightsTaken = 0;
    this._sightRect = { u0: 0, u1: 1, v0: 0, v1: 1 };
    this._sightPart = { u0: 0, u1: 1, v0: 0, v1: 1 };
    this._screenPlanes = new Float64Array(4 * 4);
    // ...and a picture's, asked whether it shows its own door (_wrote)
    this._picturePlanes = new Float64Array(SIGHT_PLANES * 4);
    this._cellCenter = { x: 0, y: 0, z: 0 };
    this._drawingDoors = []; // scratch: the gates a run of door passes draws
    this._passOptions = {}; // scratch: a player pass's PortalView.render options
    this._duePasses = []; // scratch: the faces of a door an eye is about to draw
    this._beyondViews = []; // scratch: views shown for one door's passes only
    this._beyondPlanes = new Float64Array(4 * 4); // ...and the screen's edges
    // Neighbours registered since the last frame, waiting for their idle-time
    // GPU warm-up (_warmInIdleTime: it needs the frame's renderer); its
    // camera and 1x1 target, made on first use
    this._unwarmed = [];
    this._warmCamera = null;
    this._warmTarget = null;
    // The doorway cell the player currently occupies, else null. Crossing
    // commits ON ENTRY, so after a swap this is the DESTINATION gate; it
    // re-arms only once the player walks fully out of the cell (hysteresis
    // against boundary jitter).
    // { gate, crossed: came through (false: stepped back into the cell they
    //   first entered, or never could cross), side: the cell's side (a
    //   facing) toward the area they came from — unknown: no way back }
    this._insideDoor = null;
    this._transitioning = false;
    this._onCrossed = null;
    // The pulse the gates last woke at (0: none yet) and how often they did
    // (_wakeOnPulseMove); the areas whose sounds they know (_wakeChangedEars)
    this._pulseRef = 0;
    this.pulseWakes = 0;
    this._earAreas = new Set();
    this._generation = 0; // bumped on reset: discards in-flight neighbor loads

    // Registered as the world's cross-area services (avoids import cycles:
    // Creature/ListeningManager reach us through these hooks, not imports)
    gameState.world = this;
    ListeningManager.seamRouter = (noteEvent, sourceArea, listenerArea, listener) =>
      this._routeThroughDoor(noteEvent, sourceArea, listenerArea, listener);
  }

  /**
   * @param {THREE.Scene} mainScene - the render scene; the ACTIVE area's
   *   content group lives here (a neighbor's lives in its own Area.scene)
   * @param {(puzzleData: object, arrivalGate: Gate) => void} [onCrossed] -
   *   notified after a crossing completes with the destination puzzle and
   *   the gate the player arrived AT (UI refresh hooks; an `ending` arrival
   *   gate triggers the thanks-for-playing overlay)
   */
  initialize(mainScene, onCrossed) {
    this._mainScene = mainScene;
    this._onCrossed = onCrossed || null;
  }

  /** Tear the whole world down (leaving for the menu). */
  reset() {
    // A new world: nothing has happened in it yet
    WorldMemory.reset();
    this._pulseRef = 0; // no pulse yet (_wakeOnPulseMove)
    this._generation += 1;
    this._disposeViews();
    this._newViews = [];
    this._setActiveArea(null);
    for (const area of this._areas.values()) {
      area.dispose();
    }
    for (const area of this._scenery.values()) area.dispose();
    this._scenery.clear();
    this._sceneryLoading.clear();
    this._neighborsLoading.clear();
    for (const target of this._screenTargets) target.dispose();
    this._screenTargets.length = 0;
    this._screenTargetsUsed = 0;
    // Voices still queued for its creatures went with them
    AudioPrewarm.reset();
    this._areas.clear();
    this._doors = [];
    this._doorOf.clear();
    this._tileMirrors = []; // meshes died with their areas' groups
    this._retained.clear();
    this._linkedGates = [];
    // Door-pass scratch naming the old world's gates and views goes with it
    this._drawingDoors.length = 0;
    this._unwarmed.length = 0;
    this._sweepOverflow.clear();
    // A new world is not a turn of the view
    this._lastLook = null;
    this._lookTurn = 0;
    this._transitioning = false;
    this._insideDoor = null;
  }

  /**
   * Enter the world at the given puzzle: build it as the active area, place
   * the player at its start, and start the ONE world clock at its tempo.
   * Any previously loaded world is torn down first.
   * @param {object} puzzleData - validated puzzle JSON
   * @param {?object} [saved] - a saved world to go on with (core/SaveGame),
   *   `puzzleData` being the area its player stands in
   * @param {Map<string, object>} [puzzles] - every puzzle `saved` names
   * @returns {Area} the new active area
   */
  enterWorld(puzzleData, saved = null, puzzles = null) {
    // An active area we don't own (the test harness's sandbox) must still be
    // torn down — its entities hold ListeningManager registrations
    const orphan =
      gameState.activeArea && gameState.activeArea !== this._activeArea
        ? gameState.activeArea
        : null;
    this.reset();
    if (orphan) orphan.dispose();
    // Clock FIRST: creatures schedule their next sing from the clock at
    // construction time, so the world's clock must exist before buildArea
    gameState.initMusicalClock((saved && saved.entryTempo) || puzzleData.tempo || 120);
    if (saved) {
      // What happened, and the beat it had reached, before anything is built
      gameState.musicalClock.currentBeat = saved.beat;
      gameState.musicalClock.setTempo(saved.tempo);
      WorldMemory.restore(saved.memory, puzzles);
    }
    const area = PuzzleLoader.buildArea(puzzleData);
    this._areas.set(area.id, area);
    // The entry area is heard from its start: nothing to wake
    // (_wakeChangedEars); a saved one's gates wake into its middle
    this._earAreas = new Set(saved ? [] : [area.id]);
    this._setActiveArea(area);
    if (saved) this._placeSavedPlayer(saved, area);
    else PuzzleLoader.placePlayerAtStart(puzzleData, gameState);
    this._afterActiveChange();
    if (saved && saved.player.insideDoor) {
      // Saved in a doorway they had crossed: no crossing until they step out
      const gate = this._linkedGates.find((g) => g.gateId === saved.player.insideDoor);
      const { doorSide, doorCrossed } = saved.player;
      if (gate) {
        this._insideDoor = { gate, crossed: doorCrossed !== false, side: doorSide || null };
      }
    }
    return area;
  }

  /**
   * The player as a saved world left them (core/SaveGame). In a level edited
   * since, the floor they stood on may be gone, or walled over: they start at
   * the spawn, with all they carry.
   */
  // eslint-disable-next-line class-methods-use-this
  _placeSavedPlayer({ player, activeWaystone }, area) {
    // (saves from before 2026-12-27 may hold empty slots: they are dropped)
    const carried = player.inventory.filter(Boolean);
    const before = player.inventory.slice(0, player.activeSlot).filter(Boolean).length;
    Object.assign(gameState.player, {
      position: { ...player.position },
      elevation: player.elevation,
      activeSlot: Math.max(0, Math.min(before, carried.length - 1)),
      // Ids of their own: this session's takes count from 1 again
      inventory: carried.map((held, i) => ({ ...held, id: `saved_${i}` })),
    });
    gameState.activeWaystone = activeWaystone;
    const { elevationGrid: grid } = area;
    const cell = grid.worldToGrid(player.position.x, player.position.z);
    const walledOver = area.entityManager.getByType('wall').some(({ position }) => {
      const wall = grid.worldToGrid(position.x, position.z);
      const storey = Math.round(position.y / ELEVATION_HEIGHT);
      return wall.x === cell.x && wall.z === cell.z && storey === Math.round(player.elevation);
    });
    if (walledOver || !grid.inBounds(cell.x, cell.z)) {
      PuzzleLoader.placePlayerAtStart(area.puzzle, gameState);
      return;
    }
    // The same view, whatever the mouse adds to it now
    gameState.camera.viewCenter = [...player.view];
    const shown = CameraController.getView(gameState);
    gameState.camera.viewCenter = player.view.map((angle, i) => 2 * angle - shown[i]);
    syncCameraToPlayer(gameState.player.position);
  }

  /** The gate id of the doorway the player stands in after crossing, or null. */
  occupiedDoor() {
    return this._insideDoor ? this._insideDoor.gate.gateId : null;
  }

  /** That doorway's `{ side, crossed }` (_insideDoor), or null. */
  doorwayState() {
    if (!this._insideDoor) return null;
    const { side = null, crossed } = this._insideDoor;
    return { side, crossed };
  }

  /** Every loaded area: the active one and its live neighbours. */
  loadedAreas() {
    return [...this._areas.values()];
  }

  /** The area the player stands in (null when no world is loaded). */
  getActiveArea() {
    return this._activeArea;
  }

  /** A loaded area by puzzle id (active or neighbor), or null. */
  getArea(puzzleId) {
    return this._areas.get(puzzleId) || null;
  }

  /**
   * Advance every loaded area's simulation — the neighbor behind a doorway
   * is exactly as alive as the area the player stands in. Then sync door
   * pairs (one door, two faces) and the tempo gradient.
   */
  updateAreas(deltaTime) {
    // A world's first pulse is set BEFORE anything sings in it, so no first
    // song is laid out at the level's tempo and judged at another
    if (!this._pulseRef) this._updateTempoGradient(deltaTime);
    for (const area of this._areas.values()) {
      area.update(deltaTime);
    }
    for (const area of this._scenery.values()) area.updateScenery(deltaTime);
    this._joinDoorCells();
    // A door that opened since may show what lies beyond the next one
    this._sceneryWait -= 1;
    if (this._sceneryWait <= 0) this._loadScenery();
    this._mirrorDoorPairs();
    this._updateTempoGradient(deltaTime);
  }

  /**
   * Make the two drawings of every doorway's cell the same (each linked
   * area has its own: AreaLight.joinDoors), so a crossing swaps nothing seen.
   * What a pair needs is worked out once per pair of gates.
   */
  _joinDoorCells() {
    for (const area of this._areas.values()) this._joinDoorCellsOf(area);
    for (const area of this._scenery.values()) this._joinDoorCellsOf(area);
  }

  _joinDoorCellsOf(area) {
    const joined = this._joinedDoors;
    joined.length = 0;
    const gates = linkedGatesOf(area.entities);
    for (let i = 0; i < gates.length; i += 1) {
      const gate = gates[i];
      const { puzzleId, gateId } = gate.link;
      const other = this._areas.get(puzzleId) || this._scenery.get(puzzleId);
      let door = this._doorCells.get(gate);
      if (other && (!door || door.light !== other.light)) {
        const partner = linkedGatesOf(other.entities).find((g) => g.gateId === gateId);
        door = partner ? doorCell(gate, partner, other.light) : null;
        this._doorCells.set(gate, door);
      }
      if (other && door) joined.push(door);
    }
    area.light.joinDoors(joined);
  }

  /**
   * Is the player horizontally inside this gate's cell?
   * @param {Gate} gate
   * @param {number} [inset] - shrink the cell by this margin (the commit
   *   zone is inset so boundary jitter can't flicker the world)
   */
  // eslint-disable-next-line class-methods-use-this
  _playerInCell(gate, inset = 0) {
    const { position } = gameState.player;
    const half = WORLD_SCALE / 2 - inset;
    return (
      Math.abs(position.x - gate.position.x) < half && Math.abs(position.z - gate.position.z) < half
    );
  }

  /**
   * Per-frame doorway check (PLAYING only). Crossing commits ON ENTRY
   * (ruled 2026-07-09): stepping into an open linked gate's cell teleports
   * at once — the player is IN the new space, and every exit is plain
   * walking against the destination's real geometry, but for the side they
   * came in by (stepBack). The commit zone is
   * inset by DOORWAY_COMMIT_DEPTH and the occupied cell re-arms only after
   * a full step out, so cell-edge jitter never flickers the world.
   * A door never closes on its occupant: Gate holds itself in occupied
   * overtime (solid outside, open within) until they step clear.
   */
  update() {
    if (this._transitioning) return;

    if (this._insideDoor) {
      // Occupying a doorway cell (normally the destination face after a
      // swap): roam freely; re-arm once fully out (BODY included: negative
      // inset). Walking through consumes nothing: a door is open until one
      // of its keys is taken (Gate.keyTaken), whoever passes.
      const { gate, crossed, side } = this._insideDoor;
      if (this._playerInCell(gate, -PLAYER_COLLISION_RADIUS - 0.05)) {
        // Stepped back into the cell they first entered, and now on into it
        // again: through once more
        if (!crossed && side && gate.isOpen && this._goesOn(gate, side)) this._cross(gate);
        return;
      }
      this._insideDoor = null;
      return;
    }

    if (this._linkedGates.length === 0) return;
    const { elevation } = gameState.player;
    for (const gate of this._linkedGates) {
      if (!gate.isOpen) continue;
      const sameLevel = Math.round(gate.position.y / ELEVATION_HEIGHT) === elevation;
      if (!sameLevel) continue;
      if (this._playerInCell(gate, DOORWAY_COMMIT_DEPTH)) {
        this._cross(gate);
        return;
      }
    }
  }

  /** How far inside `side` of the gate's cell a spot is (world units). */
  // eslint-disable-next-line class-methods-use-this
  _depthFrom(gate, side, { x, z }) {
    const out = FACING_VECTORS[side];
    return WORLD_SCALE / 2 - out.x * (x - gate.position.x) - out.z * (z - gate.position.z);
  }

  /** Has the player, back in the cell they entered by `side`, gone on into it? */
  _goesOn(gate, side) {
    const { position } = gameState.player;
    if (this._depthFrom(gate, side, position) > DOORWAY_GO_ON_DEPTH) {
      return this._playerInCell(gate);
    }
    // ...or up against another side: beyond it too is the other area
    return FACINGS.some((f) => {
      const depth = this._depthFrom(gate, f, position);
      return f !== side && depth > 0 && depth < DOORWAY_BACK_DEPTH;
    });
  }

  /**
   * The player is about to move to `to` (the two walks: motion.js and the
   * test harness, before they resolve the step). In a doorway they came
   * through, a step back across the side they came in by takes them back:
   * that side shows where they came from (_occupantFaces), so it is where it
   * leads, whatever stands behind the door on this side. Only while the door
   * is open: shut, it shows this area, wall and all, and they leave by its
   * own room (CollisionDetector.shutGateBlocks).
   * @param {{x: number, z: number}} to
   * @returns {boolean} true if they were taken back (the step is spent)
   */
  stepBack(to) {
    const inside = this._insideDoor;
    if (!inside || !inside.crossed || !inside.side || this._transitioning) return false;
    const { gate, side } = inside;
    if (!gate.isOpen || !gate.link || !this._areas.has(gate.link.puzzleId)) return false;
    if (!this._onLayerOf(gate) || !this._playerInCell(gate)) return false;
    const depth = this._depthFrom(gate, side, to);
    if (depth >= DOORWAY_BACK_DEPTH) return false;
    if (depth >= this._depthFrom(gate, side, gameState.player.position)) return false;
    this._cross(gate, { back: true });
    return !this._insideDoor || this._insideDoor.gate !== gate;
  }

  /** Is the player on the storey this gate stands on? */
  // eslint-disable-next-line class-methods-use-this
  _onLayerOf(gate) {
    return Math.round(gate.position.y / ELEVATION_HEIGHT) === gameState.player.elevation;
  }

  /**
   * Which faces of `gate` show to a player standing IN its cell (null: they
   * are not, so all of them). The two linked cells are one place, and the
   * player is on one side of it: come through, all round them is this area
   * but for the side they came in by, whose panel shows the area they left
   * (it used to show this area's wall there, which vanished as they walked
   * out: playtest, 2026-12-27). On the near side it is the other way round.
   * A face's panel hangs on the OPPOSITE side of the cell.
   * @returns {?Set<string>} facings
   */
  _occupantFaces(gate) {
    if (!this._activeArea || gate.area !== this._activeArea) return null;
    if (!this._onLayerOf(gate) || !this._playerInCell(gate)) return null;
    const inside = this._insideDoor && this._insideDoor.gate === gate ? this._insideDoor : null;
    const { position } = gameState.player;
    const side = inside
      ? inside.side
      : sideOf({ x: position.x - gate.position.x, z: position.z - gate.position.z });
    if (!side) return NO_FACES;
    const behind = OPPOSITE_FACING[side];
    return new Set(FACINGS.filter((f) => (f === behind) === Boolean(inside && inside.crossed)));
  }

  /**
   * Render-loop hook (called before the main scene renders each frame): draw
   * each OPEN linked gate's neighbor view into its doorway surfaces. Doors
   * are omnidirectional: EVERY face the eye is on the outward side of gets a
   * live view (two at a corner — both visible sides see through; a working
   * door never shows a green shell). A door's faces are built once its
   * neighbor area is loaded and kept for as long as both areas stay loaded
   * (crossings included); while every linked gate is closed this is a
   * no-op, so the see-through pass costs nothing.
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Camera} camera - the player camera
   */
  renderPortals(renderer, camera) {
    this._frameId += 1;
    this._screenTargetsUsed = 0;
    for (const area of this._unwarmed) this._warmInIdleTime(area, renderer);
    this._unwarmed.length = 0;
    if (camera.quaternion && camera.fov) {
      this._playerCamera = camera;
      this._noteTurn(camera.quaternion);
    }
    this._renderDoorPasses(renderer, camera);
    // The rotor's faces show only THROUGH other door panels: a frame that
    // drew none (every door off screen or behind the eye — and so no mirror
    // sweep either) has nowhere they could be seen
    if (this._panelDrawn) this._refreshStaleFaces(renderer);
    this._panelDrawn = false;
  }

  /**
   * The same door passes for ANOTHER eye inside the current frame — the
   * deployed waystone gate's mapped eye (DeployManager.renderPortal), so a
   * door seen through the gate is see-through too. Counts no frame (face
   * freshness ages in real frames) and runs no stale rotor (renderPortals
   * runs it, once a frame); the player's renderPortals re-renders the faces
   * the real eye looks into afterwards.
   * @param {{position: {x, y, z}, pose?: THREE.Camera}} eye - `pose`: the
   *   camera whose look and lens this eye borrows to size its targets
   */
  renderPortalsFor(renderer, eye) {
    this._renderDoorPasses(renderer, eye);
  }

  /** A target of the screen's own size no panel has used this frame. */
  _nextScreenTarget(renderer) {
    const size = renderer.getDrawingBufferSize(this._screenSize);
    let target = this._screenTargets[this._screenTargetsUsed];
    if (!target) {
      target = createSceneTarget(size.x, size.y);
      this._screenTargets.push(target);
    } else if (target.width !== size.x || target.height !== size.y) {
      target.setSize(size.x, size.y);
    }
    this._screenTargetsUsed += 1;
    return target;
  }

  /** One eye's door passes: the faces it looks into, then its mirror sweep. */
  _renderDoorPasses(renderer, camera) {
    this._passId += 1;
    const doors = this._drawingDoors;
    doors.length = 0;
    for (const gate of this._linkedGates) {
      const faces = this._views.get(gate);
      if (faces === null) continue; // eslint-disable-line no-continue -- dangling link: ordinary gate
      // Render the destination while the door is open OR while a correct
      // performance is fading the shell: the other side materializes
      // THROUGH the dissolving door (the fade previews the real reward,
      // not the dead space behind the gate box).
      if (!gate.isOpen && !(gate._fade > 0)) {
        this._hideGateViews(gate);
        continue; // eslint-disable-line no-continue
      }
      doors.push(gate);
    }
    this._renderDoors(doors, renderer, camera);
    // MIRROR sweep (recursive): walk the portal graph from every door that
    // actually drew this frame, composing mapped eyes hop by hop, and
    // re-render — every frame, deepest level first — each face a chain
    // shows that the player pass did NOT draw. Level 0 then samples
    // level-1 next frame, level-1 sampled fresh level-2 THIS frame, and so
    // on: every visible recursion level updates at full frame rate with
    // the correct perspective (a creature two portals deep moves as
    // smoothly as one). Budget-capped; the rotor below remains the
    // backstop for faces no sightline touches.
    this._mirrorSweep(renderer, camera);
  }

  /**
   * Draw the doorway views of `gates` (each open, or fading open) for
   * `camera`: every face of each door exists, every face born this pass
   * gets its first write, THEN the faces the eye looks into render — so the
   * frame a door appears, those faces already show this eye's perspective,
   * and they sample peers that all hold content.
   */
  _renderDoors(gates, renderer, camera) {
    for (const gate of gates) {
      if (this._materializeFaces(gate) === null) {
        this._hideGateViews(gate);
        this._views.set(gate, null); // dangling link: the gate stays an ordinary gate
      }
      const only = this._occupantFaces(gate);
      const faces = only && this._views.get(gate);
      if (faces) for (const [f, view] of faces) if (!only.has(f)) view.setVisible(false);
    }
    const drawn = this._flushWarmUps(gates, renderer, camera);
    for (const gate of gates) {
      const faces = this._views.get(gate);
      if (faces && faces.size === FACINGS.length && !(drawn && drawn.has(gate))) {
        this._renderExteriorViews(gate, renderer, camera);
      }
    }
  }

  /** Hide every view of a gate. */
  _hideGateViews(gate) {
    const faces = this._views.get(gate);
    if (faces) for (const view of faces.values()) view.setVisible(false);
  }

  /**
   * Render see-through views for the OPEN linked gates of a specific
   * (usually neighbor) area, for an arbitrary eye — the deployable
   * waystone gate's pre-pass uses this so a door seen through the gate is
   * itself see-through even when the destination isn't the active area.
   * Only doors whose partner area is loaded render (a partner at
   * link-depth 2 isn't live). Views land in the same per-gate registry as
   * the active area's (kept while both areas stay loaded); callers hide
   * them again after sampling (hideAreaPortals) so their textures — valid
   * for this eye only — never smear into other sightlines.
   */
  renderAreaPortals(area, renderer, camera) {
    this._passId += 1;
    const doors = this._drawingDoors;
    doors.length = 0;
    for (const gate of area.entityManager.getByType('gate')) {
      if (!gate.link || !gate.link.puzzleId || !gate.isOpen) continue; // eslint-disable-line no-continue
      if (this._views.get(gate) === null) continue; // eslint-disable-line no-continue -- dangling
      doors.push(gate);
    }
    this._renderDoors(doors, renderer, camera);
  }

  /** Hide every view rendered by renderAreaPortals for this area. */
  hideAreaPortals(area) {
    for (const gate of area.entityManager.getByType('gate')) {
      this._hideGateViews(gate);
    }
  }

  /**
   * Materialize EVERY face of an open door once its neighbor is loaded —
   * not just the player-eligible ones. A panel is sampled by OTHER portal
   * passes too (mirror sightlines through doors, the waystone gate's mapped
   * eye), whose eyes see faces the player's own eye may never make
   * eligible; a lazily-created face sampled as a BLACK hole (the teleport
   * stress test: "portals start black, settle after walking around"). New
   * faces queue for their first write (_flushWarmUps) and stay hidden until
   * it lands. Every face of an open gate is then VISIBLE, whatever side the
   * eye is on: the player can't see a face they're behind anyway
   * (front-side culling), but other portals' passes must sample its last
   * content — hiding it punched a black hole into every mirror sightline.
   * @returns {?boolean} true with all four faces in place; false while the
   *   neighbor area is still loading (retried next frame); null when the
   *   link proves dangling
   */
  _materializeFaces(gate) {
    let faces = this._views.get(gate);
    if (!faces) {
      faces = new Map(); // facing -> PortalView
      this._views.set(gate, faces);
    }
    if (faces.size < FACINGS.length) {
      for (const f of FACINGS) {
        if (faces.get(f)) continue; // eslint-disable-line no-continue
        const view = this._createView(gate, f);
        if (view === undefined) return false;
        if (view === null) return null;
        faces.set(f, view);
        this._newViews.push(view);
      }
    }
    for (const view of faces.values()) view.setVisible(true);
    return true;
  }

  /**
   * Give every face born this pass its FIRST write, before any pass samples
   * it (an unwritten panel stays hidden; until then a sightline through it
   * would see the empty cell, not the door). A door into ANOTHER area shows
   * that area's scene, where none of this pass's panels show: its player
   * passes are its first write (run right here), and only the faces they
   * skip warm up. A door into its OWN area shows the scene its peers hang
   * in, so each of its faces warms up first — visible from that write on,
   * so later warm-ups sample it — and its player passes follow with every
   * peer holding content. One write per face: a second round once re-warmed
   * every new face AFTER the player passes, painting the straight-on
   * picture over the player's own perspective on the frame a door opened.
   *
   * Every one of them in the frame the door opens. Holding back the faces
   * nothing could sample yet took a walk of every chain ahead of the passes
   * to find them, and the writes it put off landed on the frames after: a
   * pair opening in The Star at 4x CPU drew its opening frame in 22 ms
   * instead of 26, a dropped frame either way, and the next one about 4 ms
   * slower (2026-10-18).
   * @param {Gate[]} gates - the doors this run draws (another door's faces
   *   wait for that door's)
   * @returns {?Set<Gate>} doors whose player passes already ran (null when
   *   none of their faces was born this pass)
   */
  _flushWarmUps(gates, renderer, camera) {
    if (this._newViews.length === 0) return null;
    const waiting = this._newViews;
    this._newViews = [];
    const drawing = new Set(gates);
    const due = [];
    for (const view of waiting) {
      if (!this._stillWaits(view)) continue; // eslint-disable-line no-continue
      if (drawing.has(view.gate)) due.push(view);
      else this._newViews.push(view);
    }
    if (due.length === 0) return null;
    const drawn = new Set();
    for (const view of due) {
      if (view.neighborArea === view.gate.area || drawn.has(view.gate)) continue; // eslint-disable-line no-continue -- own area: below
      drawn.add(view.gate);
      this._renderExteriorViews(view.gate, renderer, camera);
    }
    for (const view of due) {
      if (!view.written) this._warmUpView(view, view.gate, view.facing, renderer);
    }
    return drawn;
  }

  /** Is `view` still a face of its door with no write yet (_newViews)? */
  _stillWaits(view) {
    const faces = this._views.get(view.gate);
    return Boolean(faces) && faces.get(view.facing) === view && !view.written;
  }

  /**
   * Standard door look from outside: every face the eye is on the outward
   * side of renders the partner's world (two at a corner) — the faces that
   * re-render FRESH for this eye.
   */
  _renderExteriorViews(gate, renderer, camera) {
    const faces = this._views.get(gate);
    // The eye must be past a panel's plane (the cell's far face for that
    // approach) to look into it. Oblique sightlines through the cell
    // legitimately hit the SIDE panels, so more than one can be eligible at
    // once.
    let eligible = false;
    for (const f of FACINGS) eligible = eligible || this._canLookInto(gate, f, camera.position);
    if (!eligible) return;
    // The APPROACH panel owns the true doorway clip plane, and EVERY visible
    // panel clips with it, so the oblique side windows slice the neighbor
    // along the doorway axis instead of perpendicular to it (a perpendicular
    // slice shows a full-height cross-section that pops the neighbor's
    // apparent geometry as the eye moves — the "wall height jumps on one
    // step" bug). The approach is the OPEN face the eye is furthest beyond
    // (see _approachFacing): for a door sitting in a wall that is always the
    // facing axis — standing off to the SIDE of such a door and looking back
    // must still clip along the doorway, not sideways through the wall — but
    // a FREESTANDING door (a teleport pair in open floor) is really
    // approached from whichever side the player is on, and clipping along
    // its authored facing there sliced every sightline sideways: black side
    // panels, and viewer-side content painting into the view.
    // (Found for the first face that renders.) Every face is materialized
    // before any renders (_renderDoors); fall back to per-panel clips if the
    // approach face somehow is not (defensive).
    // From INSIDE the cell each panel clips by its own plane alone: nothing
    // stands between the eye and a panel there, and the shared plane cut off
    // whatever a side panel shows further back than the doorway, sky and all
    // (a black strip beside the player until they crossed, 2026-12-27)
    const { x, z } = camera.position;
    const inCell =
      Math.abs(x - gate.position.x) < WORLD_SCALE / 2 &&
      Math.abs(z - gate.position.z) < WORLD_SCALE / 2;
    let approachView = inCell ? null : undefined;
    const due = this._duePasses;
    due.length = 0;
    for (const f of FACINGS) {
      if (!this._canLookInto(gate, f, camera.position)) continue; // eslint-disable-line no-continue
      const view = faces.get(f);
      // A pass may skip (frustum cull) — only a face actually on screen
      // counts as this eye's. _playerFresh drives the mirror sweep (an
      // ELIGIBLE face that was frustum-culled still needs a mirror render);
      // _freshFrame drives the stale rotor.
      if (!view.shown || !view.inView(camera)) continue; // eslint-disable-line no-continue
      const footprint = view.footprint(camera, renderer);
      view._screenShare = footprint ? footprint.screenShare : 1;
      if (
        !view.showsScreen &&
        this._restsThisFrame(view, footprint, camera, camera.position, renderer)
      ) {
        // On screen, showing this same eye's picture from a frame or two
        // ago: the eye owns it this frame all the same
        view._playerFresh = this._passId;
        this._panelDrawn = true;
        continue; // eslint-disable-line no-continue
      }
      due.push({ view, footprint });
    }
    if (due.length === 0) return;
    // What the neighbour's own open doors show, for these passes alone
    this._showBeyond(gate, due, renderer, camera);
    for (const { view, footprint } of due) {
      if (approachView === undefined) {
        approachView = faces.get(this._approachFacing(gate, camera)) || null;
      }
      const options = this._passOptions;
      options.clipOverride = approachView ? approachView.clipPlane : null;
      // The approach panel's eye-side walls ride along with its clip plane:
      // the shared plane's overreach can graze their faces in EVERY panel's
      // pass, not just the approach panel's own.
      options.extraWallHide = approachView ? approachView.wallHide(camera) : null;
      options.footprint = footprint;
      // Near enough to look coarse: at the screen's own pixels, so nothing
      // sharpens as the player steps through (2026-12-27)
      const onScreen =
        camera === this._playerCamera &&
        view.written &&
        Boolean(footprint && footprint.box) &&
        footprint.screenShare > 0 &&
        view.outgrows(footprint, renderer);
      if (camera === this._playerCamera) view.showsScreen = false;
      if (onScreen && view.neighborArea === gate.area) {
        // A door into its own area can show itself: its picture copies the
        // panel's own from the frame before (_wrote), so that one is kept up
        options.screenTarget = null;
        if (view.render(renderer, camera, options)) this._wrote(view, camera, camera.position);
      }
      options.screenTarget = onScreen ? this._nextScreenTarget(renderer) : null;
      if (view.render(renderer, camera, options)) {
        if (!onScreen) this._wrote(view, camera, camera.position);
        view._playerFresh = this._passId;
        this._panelDrawn = true;
      }
    }
    for (const view of this._beyondViews) view.setVisible(false);
    this._beyondViews.length = 0;
    due.length = 0;
  }

  /**
   * A door of the player's area is about to be drawn (`due`, the faces of
   * `gate` the eye looks into): draw first what the open doors of the area
   * beyond show for the eye as that door maps it, so a door seen through a
   * door is see-through too, exactly as it will be the moment the player
   * steps into this one. Only faces some part of `due` can show; they hang in
   * the neighbour's scene for these passes alone (the caller hides them: each
   * picture is right for this door's eye only). One door deep.
   */
  _showBeyond(gate, due, renderer, camera) {
    const shown = this._beyondViews;
    shown.length = 0;
    const area = due[0].view.neighborArea;
    if (gate.area !== this._activeArea || area === this._activeArea || !area || area.scenery)
      return;
    const doors = area.entityManager.getByType('gate');
    const partner = this._partnerGate(gate);
    const leadsOn = (door) =>
      door !== partner &&
      door.link &&
      door.link.puzzleId &&
      (door.isOpen || door._fade > 0) &&
      this._views.get(door) !== null; // (null: a dangling link)
    if (!doors.some(leadsOn)) return;

    // What the eye sees of the neighbour: through each face, its part on screen
    const posed = Boolean(camera.quaternion && camera.fov);
    if (posed) viewPlanes(camera.position, camera, this._beyondPlanes, 0, SEAM_SLACK);
    this._sightsTaken = 0;
    const sights = [];
    for (const { view } of due) {
      const rect = this._sightRect;
      if (posed && !clipQuad(view.corners, this._beyondPlanes, 4, rect)) continue; // eslint-disable-line no-continue
      const apex = view.renderEye(camera.position);
      const sight = this._takeSight(view, posed ? rect : WHOLE_PANEL, apex, view._screenShare);
      view.sightPlanes(apex, sight.rect, sight.planes);
      sights.push(sight);
    }
    const mapped = due[0].view._map(camera.position);
    // The player's look and lens, unless the door turns them
    const turned = partner && doorTurn(gate, partner);
    const eye = { position: mapped, pose: posed && !turned ? camera : undefined };
    for (const door of doors) {
      if (!leadsOn(door) || !this._cellInSight(door, sights)) continue; // eslint-disable-line no-continue
      const seen = FACINGS.filter((f) => this._canLookInto(door, f, mapped));
      const made = this._materializeFaces(door);
      if (made === null) this._views.set(door, null);
      if (!made) continue; // eslint-disable-line no-continue
      const faces = this._views.get(door);
      for (const view of faces.values()) view.setVisible(false);
      const approach = faces.get(this._approachFacing(door, eye));
      for (const f of seen) {
        const view = faces.get(f);
        if (!this._inSight(view, sights, this._sightRect)) continue; // eslint-disable-line no-continue
        const footprint = view.footprint(eye, renderer);
        view._screenShare = footprint ? footprint.screenShare : 1;
        if (!this._restsThisFrame(view, footprint, camera, mapped, renderer)) {
          const options = {
            clipOverride: approach.clipPlane,
            extraWallHide: approach.wallHide(eye),
            footprint,
          };
          if (view.render(renderer, eye, options)) this._wrote(view, camera, mapped);
        }
        view.setVisible(true);
        shown.push(view);
      }
    }
    for (let i = 0; i < this._sightsTaken; i += 1) this._sightPool[i].view = null;
  }

  // A panel covering less than SMALL_PANEL_SHARE of the screen re-renders
  // one frame in SMALL_PANEL_EVERY, each view on its own beat (so the work
  // spreads evenly across frames) and keeps its picture in between — at
  // most SMALL_PANEL_EVERY - 1 frames old. Most open doors are small on
  // screen at any moment: at The Star's NE corner, 26 of 27 player passes
  // drew a panel under 0.5% of it.
  static SMALL_PANEL_SHARE = 0.01;

  static SMALL_PANEL_EVERY = 3;

  // ...and only while the eye has moved less than this since that render
  // (world units; running covers ~0.27 in two frames): a crossing's jump
  // re-renders at once
  static SMALL_PANEL_DRIFT = 0.5;

  /**
   * May `view` sit this pass out (see SMALL_PANEL_SHARE)? Only while what
   * it shows was drawn for this same `writer` — the eye of an exterior pass,
   * or MIRROR_WRITER — within the last SMALL_PANEL_EVERY frames, from
   * within SMALL_PANEL_DRIFT of `eye`: a picture another pass drew (a
   * warm-up, the rotor, another eye's view), an old one, or one drawn from
   * elsewhere is replaced at once, and so is one showing its own door drawn
   * over such a picture (it copies it: _wrote) — and never while the panel
   * has outgrown its picture or a creature shows through it. A
   * footprint-less pass (no pose to measure it by) never rests.
   */
  _restsThisFrame(view, footprint, writer, eye, renderer) {
    if (!footprint || footprint.screenShare >= PortalManager.SMALL_PANEL_SHARE) return false;
    // Its picture must be this writer's, and recent: a panel back on
    // screen after a while away re-renders at once
    if (view._writer !== writer) return false;
    if (this._frameId - view._freshFrame >= PortalManager.SMALL_PANEL_EVERY) return false;
    if (stepBetween(eye, view._writtenFrom) >= PortalManager.SMALL_PANEL_DRIFT) return false;
    // ...and so must the picture before it, where the panel's own door shows
    // in its picture (see _wrote): back on screen, it draws twice running
    if (!view._settled) return false;
    // Grown past its picture (approaching): re-render bigger, never soft
    if (!view.covers(footprint, renderer)) return false;
    // A creature in view always moves at full frame rate, however small
    if (view.showsCreature(eye)) return false;
    if (view._beat === undefined) {
      view._beat = this._nextBeat;
      this._nextBeat = (this._nextBeat + 1) % PortalManager.SMALL_PANEL_EVERY;
    }
    return (this._frameId + view._beat) % PortalManager.SMALL_PANEL_EVERY !== 0;
  }

  /** Record a pass that drew `view` for `writer` from `eye` (_restsThisFrame). */
  _wrote(view, writer, eye) {
    // A door into its own area can show itself in its picture, where the
    // pass copies the picture the panel showed (the double-buffered
    // cascade): that copy is right only once the picture before was this
    // writer's too, recent and from nearby. Resting on its first draw back
    // on screen kept the stale rotor's straight-on picture (or one from
    // before the eye looked away) inside its door-in-a-door two more frames.
    // A door into another area draws a scene its panels aren't in, and so
    // does a picture its own door lies outside of: a pair opening in The
    // Star drew the far door's two edge-on side panels twice running for
    // nothing
    view._settled =
      view.neighborArea !== view.gate.area ||
      (view._writer === writer &&
        this._frameId - view._freshFrame <= PortalManager.SMALL_PANEL_EVERY &&
        stepBetween(eye, view._writtenFrom) < PortalManager.SMALL_PANEL_DRIFT) ||
      !this._showsOwnDoor(view, view.drawnFrom, this._picturePlanes);
    view._freshFrame = this._frameId;
    view._writer = writer;
    if (!view._writtenFrom) view._writtenFrom = { x: 0, y: 0, z: 0 };
    view._writtenFrom.x = eye.x;
    view._writtenFrom.y = eye.y;
    view._writtenFrom.z = eye.z;
  }

  // A straight-on warm-up's picture shows only through other doors' panels
  // (a first write ahead of the pass that draws it, the stale rotor), until
  // a pass for an eye that sees it replaces it — and far smaller than its
  // stand-in eye sees the panel: with every door of The Star open, standing,
  // walking, turning and flicking at each door, the biggest any chain
  // showed was 55 px, where that eye sees the panel at ~213 (bench,
  // 2026-10-18). Half that eye's texels is twice the biggest, as a pass
  // draws most panels (PortalView's SUPERSAMPLE; one where a staff's lines
  // are thin gets more from the pass that replaces this picture): 256x256
  // targets became 128x128, The Star's 80 rotor-only ones 30 MiB -> 7.5
  static STAND_IN_SUPERSAMPLE = 0.5;

  /**
   * Seed or refresh a face's buffers with one straight-on render (an eye
   * 1.5 cells out from the face, at head height) so a portal pass sampling
   * it never reads an unwritten black target — or a frozen-in-time one.
   * Bare eye: no frustum cull applies. Its target is sized for what it
   * draws — the panel as that eye sees it through the player's lens, at
   * STAND_IN_SUPERSAMPLE: the eye only stands in for the passes that see
   * the picture, through other doors' panels.
   */
  _warmUpView(view, gate, facing, renderer) {
    const v = FACING_VECTORS[facing];
    const lens = this._playerCamera;
    view.render(
      renderer,
      {
        position: {
          x: gate.position.x + v.x * WORLD_SCALE * 1.5,
          y: gate.position.y + EYE_HEIGHT,
          z: gate.position.z + v.z * WORLD_SCALE * 1.5,
        },
        pose: lens && { quaternion: WARM_UP_TURN[facing], fov: lens.fov, aspect: lens.aspect },
      },
      { supersample: PortalManager.STAND_IN_SUPERSAMPLE }
    );
    view._freshFrame = this._frameId;
    view._writer = null;
  }

  /**
   * Public warm hook for views owned elsewhere (the waystone gate's pad
   * panels): one straight-on refresh of `view`, derived from its own gate
   * and facing.
   */
  warmView(view, renderer) {
    this._warmUpView(view, view.gate, view.facing, renderer);
  }

  /**
   * Is the eye at `eyePos` past the panel plane of `gate`'s `facing` face —
   * can that eye look into it (same math the player-eligibility uses)?
   */
  // eslint-disable-next-line class-methods-use-this
  _canLookInto(gate, facing, eyePos) {
    const v = FACING_VECTORS[facing];
    return (
      v.x * (eyePos.x - gate.position.x) + v.z * (eyePos.z - gate.position.z) + PANEL_PLANE > 0.05
    );
  }

  /** The other end of `gate`'s door pair, if both areas are loaded. */
  _partnerGate(gate) {
    const door = this._doorOf.get(gate);
    if (!door) return null;
    return door.gateA === gate ? door.gateB : door.gateA;
  }

  // Mirror-sweep budget: recursion depth of the portal-graph walk, total
  // extra passes per frame, and frontier width per level. Deep levels are
  // the smallest on screen, so the cap drops them first.
  static MIRROR_MAX_DEPTH = 4;

  static MIRROR_MAX_PASSES = 12;

  static MIRROR_MAX_FRONTIER = 16;

  // How far a chain's sight reaches past the part of a panel it can see, in
  // panel widths, measured in the panel's plane — past its edges too (a
  // panel wholly on screen is about to show what lies just past them).
  // What a door's panel shows now was decided by the sights of the frame
  // before (the panel samples last frame's sweep), so a sight covers two
  // frames of the eye moving on: 0.3 units, two frames of running. An eye
  // stepping δ shifts where a point L beyond the panel (the eye d before
  // it) lines up on it by δ·L/(d + L) < δ, so that covers every depth —
  // though what shows sweeps across deep content far faster, δ·L/d. It also
  // covers the texel a screen pixel samples past the part it sees
  // (bilinear; a target is at least 32 texels across).
  static SIGHT_MARGIN = 0.1;

  // ...and past the screen's edges, in radians on every side: two frames of
  // keyboard turning (CameraController's 0.025 a frame), or of the turn the
  // view is really making (_lookTurn) when that is faster. Mouse look turns
  // the view as far as the mouse moves — up to a quarter turn in a frame —
  // so a view turning faster than this gives every seed its whole panel
  // until the turn settles. (The first frame of a flick from rest can't be
  // foreseen: it may show a door-in-a-door's last picture for that frame.)
  static SIGHT_SLACK = 0.05;

  /**
   * Note how far the player's view turned since last frame (_lookTurn). The
   * measure settles rather than drops — the larger of this frame's turn and
   * half the last measure — since mouse moves land unevenly across frames:
   * a flick that skips a frame is still a flick.
   * @param {{x, y, z, w}} q - the player camera's quaternion
   */
  _noteTurn(q) {
    const last = this._lastLook;
    if (!last) {
      this._lastLook = { x: q.x, y: q.y, z: q.z, w: q.w };
      return;
    }
    const dot = Math.abs(q.x * last.x + q.y * last.y + q.z * last.z + q.w * last.w);
    this._lookTurn = Math.max(2 * Math.acos(Math.min(1, dot)), this._lookTurn / 2);
    last.x = q.x;
    last.y = q.y;
    last.z = q.z;
    last.w = q.w;
  }

  /**
   * Recursive mirror sweep: BFS the portal graph from every SAME-AREA
   * door that actually drew for the player this frame, composing mapped
   * eyes hop by hop (a door's mapping is one rigid translation — any
   * face's map applies), and render every face a chain shows that the
   * player pass did NOT draw — deepest level first, so a shallow mirror
   * face samples this-frame-fresh deeper content the moment it renders.
   *
   * A chain shows only what lies in its SIGHT: the part of each panel it
   * passes through that the screen (and every panel before it) can show,
   * carried from hop to hop as a pyramid from the eye that panel's picture
   * is drawn from (PortalView.sightPlanes) — narrowing at every hop. A face
   * outside every sight is never drawn where anyone can see it, and is left
   * to the stale rotor: with every door of The Star open, the faces merely
   * past a mapped eye's panel planes once filled the cap every frame while
   * almost none of them showed on screen.
   *
   * Faces are deduped shallowest-wins (the biggest on screen); a face the
   * player pass drew is skipped (its texture is already this-frame fresh;
   * self/partner recursion rides the double-buffered cascade). Chains
   * schedule cross-area doors' faces but never walk THROUGH them: their
   * views show the neighbor scene, where no panels live (pre-existing
   * limitation).
   */
  _mirrorSweep(renderer, camera) {
    this._sweepOverflow.clear();
    if (!this._walkSights(renderer, camera)) this._sightsCut = this._frameId;
    const scheduled = this._sweepScheduled; // view -> { eye, depth, bound, footprint, share }
    if (scheduled.size === 0) return;
    const ranked = [...scheduled.entries()];
    scheduled.clear();
    // Shallowest-first for the cap, biggest on screen first within a level
    // (keep what dominates the screen), then render the keepers
    // deepest-first so each level samples fresh content
    ranked.sort((a, b) => a[1].depth - b[1].depth || b[1].share - a[1].share);
    const kept = ranked.slice(0, PortalManager.MIRROR_MAX_PASSES).reverse();
    for (let i = PortalManager.MIRROR_MAX_PASSES; i < ranked.length; i += 1) {
      const [view, { share }] = ranked[i];
      if (share > 0) this._sweepOverflow.set(view, share);
    }
    for (const [view, { eye, footprint, share }] of kept) {
      const seen = footprint && { ...footprint, screenShare: share };
      if (this._restsThisFrame(view, seen, MIRROR_WRITER, eye, renderer)) continue; // eslint-disable-line no-continue
      if (view.render(renderer, { position: eye }, { footprint })) {
        this._wrote(view, MIRROR_WRITER, eye);
      }
    }
  }

  /**
   * The mirror sweep's walk (see _mirrorSweep): from the faces the eye drew
   * this pass, every face a chain's sight reaches — noted on the face
   * (view._sightFrame) and, unless the eye drew it, scheduled into
   * this._sweepScheduled.
   * @returns {boolean} false when a cap left chains unwalked
   */
  _walkSights(renderer, camera) {
    this._sightsTaken = 0;
    const scheduled = this._sweepScheduled;
    scheduled.clear();
    // A posed eye sees a seed panel only within the screen's edges — any of
    // it, next frame, while the view turns faster than SIGHT_SLACK
    const posed = Boolean(camera.quaternion && camera.fov);
    const cut = posed && this._lookTurn <= PortalManager.SIGHT_SLACK;
    if (cut) {
      const slack = Math.max(PortalManager.SIGHT_SLACK, 2 * this._lookTurn);
      viewPlanes(camera.position, camera, this._screenPlanes, 0, slack);
    }
    // Each face as its mapped eye sees it, through the player's look and
    // lens (a door's mapping is a pure translation): what its target needs,
    // and how much of the screen it can cover through its chain
    const pose = posed ? camera : camera.pose;
    // Seeds: doors whose views the player is actually looking into, each
    // through the part of its drawn panels on screen. Each chain also
    // carries a BOUND on how much of the screen anything seen through it
    // can cover: the seed door's own share (a mirror face can be no bigger
    // on screen than the panel it is seen through)
    let frontier = [];
    for (const gate of this._linkedGates) {
      if (!this._isSameAreaDoor(gate)) continue; // eslint-disable-line no-continue
      const faces = this._views.get(gate);
      if (!faces || faces.size === 0) continue; // eslint-disable-line no-continue
      let bound = -1;
      let sights = null;
      for (const v of faces.values()) {
        if (v._playerFresh !== this._passId) continue; // eslint-disable-line no-continue
        bound = Math.max(bound, v._screenShare);
        const rect = this._sightRect;
        if (cut && !clipQuad(v.corners, this._screenPlanes, 4, rect)) continue; // eslint-disable-line no-continue
        sights = sights || [];
        sights.push(this._takeSight(v, cut ? rect : WHOLE_PANEL, v.drawnFrom, v._screenShare));
      }
      if (sights) frontier.push({ gate, eye: camera.position, bound, sights });
    }
    // Biggest door first: a face seen through several is scheduled for the
    // one it shows biggest in (shallowest-wins, then first-found), and the
    // frontier cap keeps the biggest chains (bounds pass down unchanged)
    frontier.sort((a, b) => b.bound - a.bound);

    let walkedAll = true;
    for (
      let depth = 1;
      depth <= PortalManager.MIRROR_MAX_DEPTH && frontier.length > 0;
      depth += 1
    ) {
      const next = [];
      for (const { gate: source, eye, bound, sights } of frontier) {
        const sourceFaces = this._views.get(source);
        const [anyView] = sourceFaces.values();
        const mapped = anyView._map(eye);
        const partner = this._partnerGate(source);
        for (const sight of sights) this._aimSight(sight);
        for (const gate of this._linkedGates) {
          if (gate === source || gate === partner) continue; // eslint-disable-line no-continue
          if (!gate.isOpen && !(gate._fade > 0)) continue; // eslint-disable-line no-continue
          const faces = this._views.get(gate);
          if (!faces) continue; // eslint-disable-line no-continue
          // Out of every sight, cell and all: none of its panels to clip
          if (!this._cellInSight(gate, sights)) continue; // eslint-disable-line no-continue
          let seen = null;
          for (const f of FACINGS) {
            const view = faces.get(f);
            if (!view || !view.surface.visible || !this._canLookInto(gate, f, mapped)) continue; // eslint-disable-line no-continue
            const rect = this._sightRect;
            if (!this._inSight(view, sights, rect)) continue; // eslint-disable-line no-continue
            view._sightFrame = this._frameId;
            // Seen from here: its picture is the player's own, or the one
            // this sweep draws for the eye it was scheduled with
            let apex = view.drawnFrom;
            let share = view._screenShare;
            if (
              view._playerFresh !== this._passId ||
              (view.showsScreen && view._freshFrame !== this._frameId)
            ) {
              let entry = scheduled.get(view);
              if (!entry) {
                const footprint = pose
                  ? view.footprint({ position: mapped, pose }, renderer)
                  : null;
                entry = {
                  eye: mapped,
                  depth,
                  bound,
                  footprint,
                  share: footprint ? Math.min(footprint.screenShare, bound) : 1,
                };
                scheduled.set(view, entry);
              }
              apex = view.renderEye(entry.eye);
              share = entry.share;
            }
            seen = seen || [];
            seen.push(this._takeSight(view, rect, apex, share));
          }
          // The chain continues through what it sees of this door's view —
          // but only same-area doors show panels to keep refreshing
          if (seen && this._isSameAreaDoor(gate)) {
            if (next.length < PortalManager.MIRROR_MAX_FRONTIER) {
              next.push({ gate, eye: mapped, bound, sights: seen });
            } else {
              walkedAll = false; // a chain left unwalked
            }
          }
        }
      }
      frontier = next;
      // Deeper faces rank after every face already scheduled: once the cap
      // is full, none of them could make it
      if (scheduled.size >= PortalManager.MIRROR_MAX_PASSES) break;
    }
    // Chains left past the depth or pass cap: what they show is unknown
    if (frontier.length > 0) walkedAll = false;

    // The walk's scratch has served: none of it may keep a view reachable
    // (and the torn-down world behind it) once that view is gone
    for (let i = 0; i < this._sightsTaken; i += 1) this._sightPool[i].view = null;
    return walkedAll;
  }

  /**
   * Point `sight`'s pyramid (sight.planes) through what it shows. A panel
   * whose picture shows a panel of its OWN door repeats its whole last
   * picture there, shrunk (that recursion rides the double-buffered
   * cascade), so any part of it can reach the screen: such a sight takes
   * the whole panel (and SIGHT_MARGIN past it).
   */
  _aimSight(sight) {
    const { view, apex, rect, planes } = sight;
    const margin = PortalManager.SIGHT_MARGIN;
    // Short of the whole panel and its margin: does the picture show its door?
    if (
      (rect.u0 > -margin || rect.u1 < 1 + margin || rect.v0 > -margin || rect.v1 < 1 + margin) &&
      this._showsOwnDoor(view, apex, planes)
    ) {
      reachPast(rect, WHOLE_PANEL, margin);
    }
    view.sightPlanes(apex, rect, planes);
  }

  /**
   * Can a picture of `view` drawn from `apex` (neighbor space) show a panel
   * of its own door — the panel itself included? Conservative: what stands
   * in front of that panel is not looked at.
   * @param {Float64Array} planes - scratch for SIGHT_PLANES planes
   */
  _showsOwnDoor(view, apex, planes) {
    view.sightPlanes(apex, WHOLE_PANEL, planes);
    for (const own of this._views.get(view.gate).values()) {
      if (
        own.surface.visible &&
        own.facesToward(apex) &&
        clipQuad(own.corners, planes, SIGHT_PLANES, this._sightPart)
      ) {
        return true;
      }
    }
    return false;
  }

  /** Could any of `sights` reach into `gate`'s cell (its bounding sphere)? */
  _cellInSight(gate, sights) {
    const center = this._cellCenter;
    center.x = gate.position.x;
    center.y = gate.position.y + WORLD_SCALE / 2;
    center.z = gate.position.z;
    for (const sight of sights) {
      if (sphereInPlanes(sight.planes, SIGHT_PLANES, center, CELL_REACH)) return true;
    }
    return false;
  }

  /**
   * Does any of `sights` show part of `view`'s panel? Its picture must face
   * the panel, and the panel reach into its pyramid. The bounds of what they
   * show, in quad coordinates (portalMath.clipQuad), go to `out`.
   */
  _inSight(view, sights, out) {
    const part = this._sightPart;
    let seen = false;
    for (const sight of sights) {
      if (!view.facesToward(sight.apex)) continue; // eslint-disable-line no-continue
      if (!clipQuad(view.corners, sight.planes, SIGHT_PLANES, part)) continue; // eslint-disable-line no-continue
      if (seen) {
        out.u0 = Math.min(out.u0, part.u0);
        out.u1 = Math.max(out.u1, part.u1);
        out.v0 = Math.min(out.v0, part.v0);
        out.v1 = Math.max(out.v1, part.v1);
      } else {
        Object.assign(out, part);
        seen = true;
      }
    }
    return seen;
  }

  /**
   * A sight through `view`: the part `rect` of its panel, reaching
   * SIGHT_MARGIN past it (past the panel's edges too), seen in a picture
   * drawn from `apex`. A panel under SMALL_PANEL_SHARE of the screen
   * (`share`) may keep its picture two more frames while the eye moves on
   * (_restsThisFrame): its sight is the whole panel (and the margin past
   * it). Recycled every sweep — never keep one.
   */
  _takeSight(view, rect, apex, share) {
    if (this._sightsTaken === this._sightPool.length) {
      this._sightPool.push({
        view: null,
        rect: { u0: 0, u1: 1, v0: 0, v1: 1 },
        apex: { x: 0, y: 0, z: 0 },
        planes: new Float64Array(SIGHT_PLANES * 4),
      });
    }
    const sight = this._sightPool[this._sightsTaken];
    this._sightsTaken += 1;
    const seen = share < PortalManager.SMALL_PANEL_SHARE ? WHOLE_PANEL : rect;
    sight.view = view;
    reachPast(sight.rect, seen, PortalManager.SIGHT_MARGIN);
    sight.apex.x = apex.x;
    sight.apex.y = apex.y;
    sight.apex.z = apex.z;
    return sight;
  }

  /** Is this linked gate an in-area teleport door (both ends live here)? */
  _isSameAreaDoor(gate) {
    return Boolean(
      this._activeArea &&
        gate.link &&
        gate.link.puzzleId === this._activeArea.id &&
        (gate.isOpen || gate._fade > 0)
    );
  }

  // A face nobody's eye has rendered for this many renderPortals frames is
  // STALE: it still shows in other portals' mirrors, and a frozen snapshot
  // (a closed gate that has since opened, a creature stuck mid-song) reads
  // as a bug the moment the world moves on. Refresh a few per frame —
  // bounded cost, a BACKSTOP for faces no direct or mirror sightline
  // touches (mirror faces render fresh via _mirrorSweep), and for mirror
  // faces past the sweep's cap.
  static STALE_MAX_FRAMES = 15;

  static STALE_REFRESH_PER_FRAME = 2;

  // ...but a face outside every sight of a sweep that walked every chain
  // can show nowhere next frame (sights reach a frame ahead): such faces
  // take turns, one every STALE_UNSEEN_EVERY frames and only when no face
  // in sight needs the refresh. A flick from rest (unforeseeable, see
  // SIGHT_SLACK) that brings one into a door's view shows its last picture
  // for that one frame: of the right door, from a straight-on eye, at most
  // about STALE_UNSEEN_EVERY frames per such face old.
  static STALE_UNSEEN_EVERY = 3;

  /**
   * Refresh the stalest faces (see STALE_MAX_FRAMES): what the mirror sweep
   * reached but had no room for first, biggest on screen first (the
   * likeliest in sight), then the oldest — where a face no sight reaches
   * takes its turn (STALE_UNSEEN_EVERY).
   */
  _refreshStaleFaces(renderer) {
    const stale = [];
    for (const [gate, faces] of this._views) {
      if (!faces || !gate.isOpen) continue; // eslint-disable-line no-continue
      for (const view of faces.values()) {
        if (!view.surface.visible) continue; // eslint-disable-line no-continue -- hidden = never sampled
        if (this._frameId - (view._freshFrame || 0) > PortalManager.STALE_MAX_FRAMES) {
          stale.push(view);
        }
      }
    }
    if (stale.length === 0) return;
    // A sight noted this frame or the last (the waystone gate's pre-pass
    // sweeps ahead of the frame's count) reaches it; or nothing is known
    const known = this._sightsCut < this._frameId - 1;
    const unseen = (view) => known && !(view._sightFrame >= this._frameId - 1);
    const overflow = this._sweepOverflow;
    stale.sort(
      (a, b) =>
        (overflow.get(b) || 0) - (overflow.get(a) || 0) ||
        (a._freshFrame || 0) - (b._freshFrame || 0)
    );
    let budget = PortalManager.STALE_REFRESH_PER_FRAME;
    let unseenTurn = this._frameId % PortalManager.STALE_UNSEEN_EVERY === 0;
    for (const view of stale) {
      if (budget === 0) break;
      if (unseen(view)) {
        if (!unseenTurn) continue; // eslint-disable-line no-continue
        unseenTurn = false;
      }
      this._warmUpView(view, view.gate, view.facing, renderer);
      budget -= 1;
    }
  }

  /**
   * The face whose OPEN plane the eye is furthest beyond — the side the
   * player actually approaches the doorway from. Faces buried in a wall (an
   * adjacent wall cell in the gate's own area) cannot be approached, so a
   * door sitting in a wall always resolves to its facing axis even when the
   * eye hugs that wall far off to the side. With every open face behind the
   * eye (inside the cell footprint), fall back to the facing-axis rule.
   */
  _approachFacing(gate, camera) {
    let approach = null;
    let best = 0.05;
    for (const f of this._openFacings(gate)) {
      const d =
        FACING_VECTORS[f].x * (camera.position.x - gate.position.x) +
        FACING_VECTORS[f].z * (camera.position.z - gate.position.z);
      if (d > best) {
        best = d;
        approach = f;
      }
    }
    if (approach) return approach;
    const axis = FACING_VECTORS[gate.facing] || FACING_VECTORS.north;
    const eyeSide =
      axis.x * (camera.position.x - gate.position.x) +
      axis.z * (camera.position.z - gate.position.z);
    return eyeSide > 0 ? gate.facing : OPPOSITE_FACING[gate.facing];
  }

  /**
   * Facings of `gate` whose adjacent cell holds no wall (in the gate's own
   * area, at the gate's storey). Gates and walls never move, so the answer
   * is cached for the gate's lifetime.
   */
  _openFacings(gate) {
    let open = this._openFacingsByGate.get(gate);
    if (open) return open;
    const entities = (gate.area && gate.area.entities) || [];
    const walls = entities.filter((e) => e.type === 'wall');
    open = FACINGS.filter((f) => {
      const v = FACING_VECTORS[f];
      const cx = gate.position.x + v.x * WORLD_SCALE;
      const cz = gate.position.z + v.z * WORLD_SCALE;
      return !walls.some(
        (w) =>
          Math.abs(w.position.x - cx) < WORLD_SCALE / 2 &&
          Math.abs(w.position.z - cz) < WORLD_SCALE / 2 &&
          Math.abs(w.position.y - gate.position.y) < WORLD_SCALE / 2
      );
    });
    this._openFacingsByGate.set(gate, open);
    return open;
  }

  /**
   * The game is paused: the clock stands (main.js no longer updates it), and
   * every creature's song stops with it, to go on from there.
   */
  pauseWorld() {
    if (gameState.musicalClock) gameState.musicalClock.pause();
    for (const creature of this._creatures()) creature.pauseSong();
  }

  resumeWorld() {
    for (const creature of this._creatures()) creature.resumeSong();
  }

  /** Every loaded area's creatures. */
  _creatures() {
    return [...this._areas.values()].flatMap((area) => area.entityManager.getByType('creature'));
  }

  // --- Doorway sound model (stage 3) -------------------------------------

  /**
   * Effective distance from the player to a position, through doors:
   * player->gate + partner-gate->position, plus the leak penalty while the
   * door is closed, minimized over the doors reaching `area`. Covers both
   * NEIGHBOR areas and doors joining two spots of the player's OWN area
   * (in-level teleport doors are sound shortcuts — a creature far across
   * the map is right there through the doorway).
   * `heardThrough` is then the face, near the player, that path comes out of
   * (null when none does): where the sound is heard FROM.
   * @returns {number} Infinity when no door connects
   */
  effectiveDistanceToPlayer(area, position) {
    const player = gameState.player.position;
    let best = Infinity;
    this.heardThrough = null;
    const path = (near, far, leak) => {
      const d =
        soundDistance(near.area, player, near.position, Infinity, 0) +
        soundDistance(far.area, far.position, position) +
        leak;
      if (d >= best) return;
      best = d;
      this.heardThrough = near;
    };
    for (const door of this._doors) {
      const leak = this._doorLeak(door);
      if (door.areaA === area && door.areaB === area && area === this._activeArea) {
        // Same-area door: either gate can be the near end
        path(door.gateA, door.gateB, leak);
        path(door.gateB, door.gateA, leak);
        continue; // eslint-disable-line no-continue
      }
      const side = this._doorSides(door, area, this._activeArea);
      if (!side) continue; // eslint-disable-line no-continue
      path(side.remoteGate, side.localGate, leak);
    }
    return best;
  }

  /**
   * Sound sources in areas ADJACENT to `area`, expressed through the
   * doorway: the returned position is the door on `area`'s side (harmony
   * forces pull/push toward the door — that's where the sound comes from)
   * and extraDistance carries the far-side leg (+ closed-door leak).
   *
   * Asked several times per frame per singing creature (every physics pass
   * plus the look's hearing), so the answer is built ONCE per area per
   * simulation frame and reused. The frame token is the world clock's beat:
   * it advances once per frame before any area updates (main.js and the
   * test harness alike) and is identical for every call within the frame —
   * at worst a far-side creature that moved earlier this frame is seen at
   * its start-of-frame spot. The list and its entries are recycled: read
   * them right away, never keep them.
   * @returns {Array<{note, doorPosition, size, extraDistance}>}
   */
  seamSourcesFor(area) {
    if (this._doors.length === 0) return NO_SOURCES;
    const clock = gameState.musicalClock;
    if (!this._seamCache) this._seamCache = new WeakMap(); // area -> entry
    let entry = this._seamCache.get(area);
    if (!entry) {
      entry = { clock: null, beat: NaN, sources: [], pool: [] };
      this._seamCache.set(area, entry);
    }
    if (clock && entry.clock === clock && entry.beat === clock.getCurrentBeat()) {
      return entry.sources;
    }
    entry.clock = clock || null;
    entry.beat = clock ? clock.getCurrentBeat() : NaN;
    const { sources, pool } = entry;
    sources.length = 0;
    for (const door of this._doors) {
      let localGate;
      let remoteGate;
      let remoteArea;
      if (door.areaA === area) {
        localGate = door.gateA;
        remoteGate = door.gateB;
        remoteArea = door.areaB;
      } else if (door.areaB === area) {
        localGate = door.gateB;
        remoteGate = door.gateA;
        remoteArea = door.areaA;
      } else {
        continue; // eslint-disable-line no-continue
      }
      // A door linking two gates of the SAME puzzle adds no seam sources —
      // same-area sound already travels directly
      if (remoteArea === area) continue; // eslint-disable-line no-continue
      const leak = this._doorLeak(door);

      for (const entity of remoteArea.entities) {
        if (!isSounding(entity)) continue;
        if (pool.length === sources.length) {
          pool.push({ note: null, doorPosition: null, size: 0, extraDistance: 0, entity: null });
        }
        const source = pool[sources.length];
        source.entity = entity;
        source.note = entity.currentNote;
        source.doorPosition = localGate.position;
        source.size = entity.size || DEFAULT_CREATURE_SIZE;
        source.extraDistance =
          soundDistance(remoteArea, remoteGate.position, entity.position, entity.audibleRange) +
          leak;
        source.range = entity.audibleRange;
        sources.push(source);
      }
    }
    return sources;
  }

  /**
   * Seam router for ListeningManager: rewrite a note event emitted in
   * `sourceArea` so a listener in `listenerArea` hears it through the best
   * connecting door — sourcePosition becomes the door on the LISTENER's
   * side, extraDistance the source->partner-gate leg (+ closed-door leak).
   *
   * One door, two ears (ruled 2026-07-11): when the LISTENER is itself a
   * face of the door the sound crosses, the pair-face leg costs NOTHING —
   * no leak, and the local leg is zero (sourcePosition becomes the listener
   * itself). A sound within source-range of either face therefore corrupts
   * (and can complete) the door's matching from both sides; a jam beside
   * one face jams the DOOR, not just the face.
   * @returns {?object} null when the areas share no door
   */
  _routeThroughDoor(noteEvent, sourceArea, listenerArea, listener = null) {
    if (!noteEvent.sourcePosition) return null;
    let best = null;
    for (const door of this._doors) {
      const side = this._doorSides(door, listenerArea, sourceArea);
      if (!side) continue;
      const ownDoor = listener !== null && (door.gateA === listener || door.gateB === listener);
      const extra =
        soundDistance(sourceArea, side.remoteGate.position, noteEvent.sourcePosition) +
        (ownDoor ? 0 : this._doorLeak(door));
      if (!best || extra < best.extra) {
        best = { localGate: side.localGate, extra };
      }
    }
    if (!best) return null;
    return {
      ...noteEvent,
      sourcePosition: best.localGate.position,
      extraDistance: (noteEvent.extraDistance || 0) + best.extra,
    };
  }

  /** Orient a door: which face is in `localArea`, which in `remoteArea`? */
  // eslint-disable-next-line class-methods-use-this
  _doorSides(door, localArea, remoteArea) {
    if (door.areaA === localArea && door.areaB === remoteArea) {
      return { localGate: door.gateA, remoteGate: door.gateB };
    }
    if (door.areaB === localArea && door.areaA === remoteArea) {
      return { localGate: door.gateB, remoteGate: door.gateA };
    }
    return null;
  }

  /** Extra effective distance across a door: 0 open, leak penalty closed. */
  // eslint-disable-next-line class-methods-use-this
  _doorLeak(door) {
    return door.gateA.isOpen || door.gateB.isOpen ? 0 : CLOSED_DOOR_LEAK_DISTANCE;
  }

  /**
   * One door, two faces: mirroring propagates the CHANGE a face made this
   * frame — an opening on either side opens both (Gate.openAsPartner), a
   * closing closes both. A pair containing a permanently-open face
   * (alwaysOpen) is deliberately NOT mirrored: that is the one-way door
   * mechanic — each face keeps its own openness.
   */
  _mirrorDoorPairs() {
    for (const door of this._doors) {
      const { gateA, gateB } = door;
      if (gateA.alwaysOpen || gateB.alwaysOpen) {
        door._prevOpenA = gateA.isOpen;
        door._prevOpenB = gateB.isOpen;
        continue; // eslint-disable-line no-continue -- one-way door: faces are independent
      }
      const aChanged = gateA.isOpen !== (door._prevOpenA ?? gateA.isOpen);
      const bChanged = gateB.isOpen !== (door._prevOpenB ?? gateB.isOpen);
      if (gateA.isOpen !== gateB.isOpen) {
        if (aChanged && !bChanged) {
          if (gateA.isOpen) gateB.openAsPartner();
          else gateB.close();
        } else if (bChanged && !aChanged) {
          if (gateB.isOpen) gateA.openAsPartner();
          else gateA.close();
        } else if (gateA.isOpen) {
          // Both changed at once, or a steady-state disagreement (e.g. a
          // face opened before its partner's area loaded): open wins — one
          // door, two faces.
          gateB.openAsPartner();
        } else {
          gateA.openAsPartner();
        }
      }
      door._prevOpenA = gateA.isOpen;
      door._prevOpenB = gateB.isOpen;
    }
  }

  /**
   * One clock, tempo owned by the active area — but tempo SHIFTS toward a
   * mismatched neighbor as the player nears its door, reaching the midpoint
   * AT the doorway. The neighbor side mirrors the blend, so tempo is
   * continuous through a crossing. Beat position is preserved (the clock
   * accumulates beats incrementally).
   */
  _updateTempoGradient(deltaTime = 1 / 60) {
    const clock = gameState.musicalClock;
    if (!clock || !this._activeArea) return;
    const pos = gameState.player.position;
    let target = tempoAt(this._activeArea, pos);
    // Every door into another area adds its pull: the far face's pulse less
    // the near one's, by its blend. (A same-area pair changes nothing.)
    for (const door of this._doors) {
      const near = door.areaA === this._activeArea;
      if (door.areaA !== door.areaB && (near || door.areaB === this._activeArea)) {
        const localGate = near ? door.gateA : door.gateB;
        const remoteGate = near ? door.gateB : door.gateA;
        const pull =
          tempoAt(near ? door.areaB : door.areaA, remoteGate.position) -
          tempoAt(this._activeArea, localGate.position);
        if (pull !== 0) target += pull * doorBlend(localGate, pos, this._doorRadius(door));
      }
    }
    // A step a walk could make in a frame is taken at once; a jump (a
    // teleport) glides. A world's first frame starts at its pulse
    if (this._pulseRef && Math.abs(target / clock.tempo - 1) > TEMPO_SLEW) {
      const k = (1 + TEMPO_SLEW) ** (Math.max(0, deltaTime) * (clock.tempo / 60));
      target = Math.min(clock.tempo * k, Math.max(clock.tempo / k, target));
    }
    if (clock.tempo !== target) clock.setTempo(target);
    this._wakeOnPulseMove(clock.tempo);
  }

  /**
   * A door pair's blend radius, the same for both faces: the smaller face's
   * audibleRange, ending half a cell short of every OTHER door out of either
   * area — so at a crossing every other door's blend is 0 on both sides, and
   * the pulse is continuous through it. Geometry only (kept per pair).
   */
  _doorRadius(door) {
    if (door._blendRadius !== undefined) return door._blendRadius;
    const half = WORLD_SCALE / 2;
    let radius = Math.min(door.gateA.audibleRange || 15, door.gateB.audibleRange || 15);
    const capBy = (area, gate) => {
      for (const other of area.entityManager.getByType('gate')) {
        const elsewhere = other.link && other.link.puzzleId && other.link.puzzleId !== area.id;
        if (other !== gate && elsewhere) {
          const dx = other.position.x - gate.position.x;
          const dz = other.position.z - gate.position.z;
          radius = Math.min(radius, Math.max(Math.hypot(dx, dz) - half, half));
        }
      }
    };
    capBy(door.areaA, door.gateA);
    capBy(door.areaB, door.gateB);
    door._blendRadius = radius; // eslint-disable-line no-param-reassign
    return radius;
  }

  /**
   * A song is laid out at the pulse of its first note, so while the pulse
   * moves, one in flight lands off its written beats. That is the world's
   * doing: once the pulse has moved by more than TEMPO_SLEW since the last
   * wake, every gate of every live area wakes into what it hears. (A correct
   * take still opens it, a wrong release still flashes.)
   */
  _wakeOnPulseMove(tempo) {
    if (!this._pulseRef) this._pulseRef = tempo;
    if (Math.abs(tempo / this._pulseRef - 1) <= TEMPO_SLEW) return;
    this._pulseRef = tempo;
    this.pulseWakes += 1;
    for (const area of this._areas.values()) {
      const gates = area.entityManager.getByType('gate');
      const timed = gates.filter((g) => g.mode !== 'chord');
      if (timed.length > 0) PortalManager._wake(timed, this._settleBeat(area, gates));
    }
  }

  static _wake(gates, settleBeat) {
    for (const gate of gates) gate.wakeIntoSong(settleBeat);
  }

  // --- Area lifecycle -----------------------------------------------------

  _setActiveArea(area) {
    if (this._activeArea && this._mainScene) {
      // Park the outgoing area's content back in its own scene so open
      // doorways into it keep rendering it live
      this._mainScene.remove(this._activeArea.group);
      this._activeArea.scene.add(this._activeArea.group);
    }
    this._activeArea = area;
    gameState.activeArea = area;
    if (area && this._mainScene) {
      area.scene.remove(area.group);
      this._mainScene.add(area.group);
    }
  }

  /**
   * After the active area changes (world entry or crossing): rescan its
   * linked gates, load missing neighbors as LIVE areas, prune areas no
   * longer adjacent, and rebuild the door set; doorway views carry over
   * (_retargetViews).
   */
  _afterActiveChange() {
    this._transitioning = false;
    this._linkedGates = this._activeArea
      ? this._activeArea.entityManager.getByType('gate').filter((g) => g.link && g.link.puzzleId)
      : [];

    // Prune areas that are neither active nor adjacent to it: what happened
    // in each is remembered (core/WorldMemory) and handed back when it is
    // built again. Retained areas (the waystone gate's own and its
    // destination) are kept live too.
    // Views hanging on (or looking into) a pruned area go first: the area's
    // teardown frees the gate meshes their panels hang on.
    const wanted = new Set(this._retained.keys());
    if (this._activeArea) wanted.add(this._activeArea.id);
    for (const gate of this._linkedGates) wanted.add(gate.link.puzzleId);
    const leaving = [];
    for (const [id, area] of [...this._areas]) {
      if (!wanted.has(id)) {
        // Everything that happened here lives on (core/WorldMemory)
        WorldMemory.snapshot(area);
        this._areas.delete(id);
        leaving.push(area);
      }
    }
    // One still in sight, through a door and the next, stays as scenery: the
    // doors into it keep their pictures. The rest are torn down
    const inSight = this._sceneryWanted();
    for (const area of leaving) {
      if (inSight.has(area.id)) {
        this._disposeViews(area, { into: false });
        area.becomeScenery();
        this._scenery.set(area.id, area);
      } else {
        this._disposeViews(area);
        area.dispose();
      }
    }
    // (One whose area is a neighbour now shows until the live one is built,
    // which replaces it: _addArea. Dropped here, its door showed nothing for
    // as long as that took: a flash at the crossing, 2026-12-27)
    for (const id of [...this._scenery.keys()]) {
      if (!inSight.has(id) && !wanted.has(id)) this._dropScenery(id);
    }
    this._retargetViews();

    for (const gate of this._linkedGates) {
      this._loadNeighbor(gate.link.puzzleId);
    }
    for (const id of this._retained.keys()) {
      this._loadNeighbor(id);
    }
    this._rebuildDoors();
  }

  /**
   * Fetch and build a neighbor puzzle as a LIVE area. Once loaded it
   * simulates every frame — Caleb's ruling: loaded means fully live.
   */
  _loadNeighbor(puzzleId) {
    if (this._areas.has(puzzleId)) return;
    const generation = this._generation;
    // The world may move on while the fetch or the idle-time build runs
    const wanted = () =>
      generation === this._generation && !this._areas.has(puzzleId) && this._stillWanted(puzzleId);
    this._neighborsLoading.add(puzzleId);
    PuzzleLoader.load(puzzleId)
      .then((data) => PuzzleLoader.buildAreaWhenIdle(data, wanted))
      .then((area) => {
        if (!area) return;
        // Same task as the build: complete the moment it is registered
        this._addArea(area);
        this._rebuildDoors();
        this._unwarmed.push(area);
      })
      .catch(() => {
        // Missing neighbor: crossing will retry the fetch and no-op on failure
      })
      .finally(() => {
        if (generation === this._generation) this._neighborsLoading.delete(puzzleId);
      });
  }

  /** `area` is live from now on; the scenery that stood in for it goes. */
  _addArea(area) {
    this._dropScenery(area.id);
    this._areas.set(area.id, area);
  }

  // Simulation frames between two looks for doors opened since (_loadScenery)
  static SCENERY_EVERY = 15;

  /**
   * The areas two doors away that can be seen: beyond an open door of ours,
   * and an open door of the neighbour there. Not the live ones.
   * @returns {Set<string>} puzzle ids
   */
  _sceneryWanted() {
    const wanted = new Set();
    for (const gate of this._linkedGates) {
      const near = gate.isOpen ? this._areas.get(gate.link.puzzleId) : null;
      if (!near || near === this._activeArea) continue; // eslint-disable-line no-continue
      for (const door of near.entityManager.getByType('gate')) {
        const id = door.isOpen && door.link ? door.link.puzzleId : null;
        if (id && !this._areas.has(id)) wanted.add(id);
      }
    }
    return wanted;
  }

  /**
   * Build what is seen two doors away, once every neighbour is live (they
   * matter more). A neighbour's open door used to show nothing until the
   * player stood in the neighbour's area: it popped up, and hid what was
   * behind it, the moment they stepped into the door before it (playtest,
   * 2026-12-27). It is SCENERY, not a live area: made live, its creatures
   * would push and be heard by the neighbour's sooner than any puzzle was
   * tried with. A door three doors away still shows nothing.
   */
  _loadScenery() {
    this._sceneryWait = PortalManager.SCENERY_EVERY;
    if (this._neighborsLoading.size > 0) return;
    const generation = this._generation;
    for (const id of this._sceneryWanted()) {
      if (this._scenery.has(id) || this._sceneryLoading.has(id)) continue; // eslint-disable-line no-continue
      const wanted = () =>
        generation === this._generation && !this._scenery.has(id) && this._sceneryWanted().has(id);
      this._sceneryLoading.add(id);
      PuzzleLoader.load(id)
        .then((data) => PuzzleLoader.buildAreaWhenIdle(data, wanted))
        .then((area) => {
          if (!area) {
            this._sceneryLoading.delete(id); // the world moved on meanwhile
            return;
          }
          // Same task as the build: it never sang or heard a note
          area.becomeScenery();
          this._scenery.set(id, area);
          this._unwarmed.push(area);
          this._sceneryLoading.delete(id);
        })
        // A missing one is not asked for again: its door shows nothing
        .catch(() => {});
    }
  }

  _dropScenery(id) {
    this._sceneryLoading.delete(id);
    const area = this._scenery.get(id);
    if (!area) return;
    this._disposeViews(area);
    this._scenery.delete(id);
    area.dispose();
  }

  _stillWanted(puzzleId) {
    return (
      this._retained.has(puzzleId) ||
      this._linkedGates.some((g) => g.link && g.link.puzzleId === puzzleId)
    );
  }

  // How many of a neighbour's pieces one warm-up step draws
  static WARM_PIECES_PER_STEP = 8;

  /**
   * Hand a neighbour built in idle time to the GPU in idle time too, a few
   * pieces a step, ahead of any door into it opening: three uploads an
   * object's buffers (and makes its vertex arrays, readies its material) on
   * the first draw that shows it, and the first pass through a door into
   * The Star drew all of it in that door's opening frame (VIII -> IX at 4x
   * CPU: 16.7 ms in renderPortals, 2.8 steady; measured 2026-10-18). Each
   * step draws the area's scene with every piece but its own few hidden,
   * into a 1x1 scene target in the pass context every door pass shares (so
   * the programs and vertex arrays it readies are theirs), and shows the
   * rest again before it returns: no frame runs in between. A door opening
   * first just finds less to do.
   */
  _warmInIdleTime(area, renderer) {
    const generation = this._generation;
    const pieces = [...area.group.children];
    const steps = [];
    for (let i = 0; i < pieces.length; i += PortalManager.WARM_PIECES_PER_STEP) {
      const few = new Set(pieces.slice(i, i + PortalManager.WARM_PIECES_PER_STEP));
      steps.push(() => this._warmPieces(area, few, renderer));
    }
    // Only while it is still a neighbour of this world: the main view draws
    // an active area
    const stillNeighbor = () =>
      generation === this._generation &&
      (this._areas.get(area.id) === area || this._scenery.get(area.id) === area) &&
      area !== this._activeArea;
    runInIdleSlices(steps, stillNeighbor).catch(() => {
      // A renderer that can't draw now (a lost context): the door's own
      // first pass uploads instead, as it always did
    });
  }

  /**
   * One warm-up step (_warmInIdleTime): draw `few` of `area`'s pieces, from
   * each of WARM_EYES.
   */
  _warmPieces(area, few, renderer) {
    if (!this._warmCamera) {
      const span = 1e4; // every piece in view: frustum culling keeps them all
      this._warmCamera = new THREE.OrthographicCamera(-span, span, span, -span, -span, span);
      this._warmTarget = createSceneTarget(1, 1);
    }
    const target = renderer.getRenderTarget();
    const planes = renderer.clippingPlanes;
    const hidden = [];
    for (const piece of area.group.children) {
      if (piece.visible && !few.has(piece)) {
        piece.visible = false;
        hidden.push(piece);
      }
    }
    try {
      renderer.setRenderTarget(this._warmTarget);
      renderer.clippingPlanes = NO_CLIP_PLANES;
      updateSceneMatrices(area.scene);
      for (const { x, y, z } of WARM_EYES) {
        this._warmCamera.position.set(x, y, z);
        renderer.render(area.scene, this._warmCamera);
      }
    } finally {
      renderer.setRenderTarget(target);
      renderer.clippingPlanes = planes;
      for (const piece of hidden) piece.visible = true;
    }
  }

  /**
   * Pin an area live regardless of link adjacency (loading it if needed) —
   * the deployable waystone gate retains its destination so the pad's
   * see-through view always has a live scene. Balanced by releaseArea.
   */
  retainArea(puzzleId) {
    if (!puzzleId) return;
    this._retained.set(puzzleId, (this._retained.get(puzzleId) || 0) + 1);
    this._loadNeighbor(puzzleId);
  }

  /**
   * Un-pin a retained area (one retainArea's worth); once nothing holds it,
   * it prunes on the next adjacency rescan.
   */
  releaseArea(puzzleId) {
    const holds = (this._retained.get(puzzleId) || 0) - 1;
    if (holds > 0) this._retained.set(puzzleId, holds);
    else this._retained.delete(puzzleId);
  }

  /**
   * Build the see-through panels for a deployed waystone gate: one
   * PortalView per cardinal face — the same box of windows an open linked
   * door gets — each showing the ACTIVE waystone's cell and the room
   * beyond it, with the waystone cell as the partner "gate" (a positional
   * stub; there is no partner mesh to hide). Each face maps to the
   * OPPOSITE exit face, so walking in from any side continues seamlessly
   * at the waystone.
   * @param {Entity} pad - the WaystoneGatePad (its mesh anchor hosts the
   *   surfaces, at gate-box-center height like a real gate mesh)
   * @param {{puzzleId: string, position: {x,y,z}}} target - active waystone
   * @returns {PortalView[]} empty while the destination area isn't loaded
   *   yet (retainArea's fetch may still be in flight)
   */
  createWaystoneGateViews(pad, target) {
    const destArea = this._areas.get(target.puzzleId);
    if (!destArea || !pad.mesh) return [];
    // A destination in the ACTIVE area lives in the main scene (its own
    // Area.scene is empty) — same rule as same-puzzle doors.
    const sceneOverride = destArea === this._activeArea ? this._mainScene : null;
    const partnerStub = { position: target.position, mesh: null, gateId: 'active-waystone' };
    return Object.keys(FACING_VECTORS).map((sourceFacing) => {
      const view = new PortalView(pad, partnerStub, destArea, {
        sceneOverride,
        sourceFacing,
        partnerFacing: OPPOSITE_FACING[sourceFacing] || 'south',
        seamTint: WAYSTONE_GOLD, // the gate that leads to the gold tile
      });
      view.setVisible(true);
      return view;
    });
  }

  /** Doors = linked gate pairs whose BOTH areas are currently loaded. */
  _rebuildDoors() {
    this._wakeChangedEars();
    this._doors = [];
    this._doorOf.clear();
    const seen = new Set();
    for (const area of this._areas.values()) {
      for (const gate of area.entityManager.getByType('gate')) {
        if (!gate.link || !gate.link.puzzleId) continue;
        const partnerArea = this._areas.get(gate.link.puzzleId);
        if (!partnerArea) continue;
        const partnerGate = partnerArea.entityManager
          .getByType('gate')
          .find((g) => g.gateId === gate.link.gateId);
        if (!partnerGate) continue;
        const key = [`${area.id}:${gate.gateId}`, `${partnerArea.id}:${partnerGate.gateId}`]
          .sort()
          .join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const door = { gateA: gate, areaA: area, gateB: partnerGate, areaB: partnerArea };
        this._doors.push(door);
        // A gate's first door, should a hand-made link name two
        for (const end of [gate, partnerGate]) {
          if (!this._doorOf.has(end)) this._doorOf.set(end, door);
        }
      }
    }
    this._rebuildTileMirrors();
  }

  /**
   * No area built or pruned makes a gate flash: it changed what some gates
   * can hear, the player did not. Every gate of an area built since the last
   * call, and every gate of a loaded area with a door into a built or pruned
   * one, wakes into the sound (Gate.wakeIntoSong).
   */
  _wakeChangedEars() {
    const before = this._earAreas;
    const now = new Set(this._areas.keys());
    const changed = new Set();
    for (const id of now) if (!before.has(id)) changed.add(id);
    for (const id of before) if (!now.has(id)) changed.add(id);
    this._earAreas = now;
    if (changed.size === 0) return;
    // Before the world's first beat no song in an older area is partway:
    // only the new areas' own gates wake
    const clock = gameState.musicalClock;
    const running = Boolean(clock) && clock.getCurrentBeat() > 0.01;
    for (const area of this._areas.values()) {
      const gates = area.entityManager.getByType('gate');
      const leadsThere = running && gates.some((g) => g.link && changed.has(g.link.puzzleId));
      if (changed.has(area.id) || leadsThere) {
        PortalManager._wake(gates, this._settleBeat(area, gates));
      }
    }
  }

  /**
   * The beat by which every creature the gates of `area` can hear (its own,
   * and those of every loaded area a door leads to) has started a song: from
   * then on they hear the steady loop, as if nothing had changed. Until then
   * a pause may be a voice that has not come round yet.
   */
  _settleBeat(area, gates) {
    const areas = new Set([area]);
    for (const gate of gates) {
      const other = gate.link && this._areas.get(gate.link.puzzleId);
      if (other) areas.add(other);
    }
    let settle = -Infinity;
    for (const { entityManager } of areas) {
      for (const c of entityManager.getByType('creature')) {
        if (!c.silenced && !c.ambient && c.nextSingBeat > settle) settle = c.nextSingBeat;
      }
    }
    return settle;
  }

  /**
   * A waystone under ONE face of a door is the same tile under BOTH faces —
   * a linked pair is one cell seen from two sides. But the portal panel sits
   * on the far plane of the cell and can only paint what falls within the
   * doorway aperture; a floor tile in the doorway cell itself projects
   * mostly OUTSIDE the panel from an approaching eye, clipping it to a
   * sliver at the threshold. So each door face whose PARTNER cell holds a
   * waystone gets a visual-only mirror mesh at its own cell: a clone
   * sharing the real tile's geometry AND material instance, so the
   * breathing pulse and clear-flash stay in sync for free (the neighbor is
   * fully live). Gameplay needs no mirror — stepping into the cell commits
   * the crossing, and the REAL tile fires on arrival.
   */
  _rebuildTileMirrors() {
    for (const { mesh, group } of this._tileMirrors) group.remove(mesh);
    this._tileMirrors = [];
    for (const door of this._doors) {
      this._mirrorDoorTile(door.areaA, door.gateA, door.areaB, door.gateB);
      this._mirrorDoorTile(door.areaB, door.gateB, door.areaA, door.gateA);
    }
  }

  /**
   * If `fromGate`'s cell holds a waystone and `toGate`'s own cell does not,
   * clone the tile's mesh under `toGate` in `toArea`.
   */
  _mirrorDoorTile(fromArea, fromGate, toArea, toGate) {
    const tile = waystoneAtGate(fromArea, fromGate);
    if (!tile || !tile.mesh || waystoneAtGate(toArea, toGate)) return;
    const mirror = tile.mesh.clone(); // shares geometry + material: glow stays in sync
    const lift = tile.mesh.position.y - tile.position.y;
    mirror.position.set(toGate.position.x, toGate.position.y + lift, toGate.position.z);
    mirror._isWaystoneMirror = true; // tag for tests/debugging
    toArea.group.add(mirror);
    this._tileMirrors.push({ mesh: mirror, group: toArea.group });
  }

  /**
   * Free doorway views: those hanging on or (unless `into` is false) looking
   * into `area`, or every view when no area is given (world teardown).
   */
  _disposeViews(area = null, { into = true } = {}) {
    for (const [gate, faces] of [...this._views]) {
      const [anyView] = faces ? faces.values() : [];
      const involved =
        !area || gate.area === area || Boolean(into && anyView && anyView.neighborArea === area);
      if (involved) {
        if (faces) for (const view of faces.values()) view.dispose();
        this._views.delete(gate);
      }
    }
  }

  /**
   * A crossing swaps areas, never rebuilds them — and never rebuilds a door
   * either (an in-area teleport changes nothing a view depends on; a round
   * trip finds the old area's doors as it left them). Every surviving view
   * follows its neighbor area's content into whichever scene now holds it
   * (the main scene for the active area), and a door no longer in play —
   * the old area's, now a neighbor's — hides: nothing renders it there, so
   * a cross-area pass into that area would show it frozen. Dangling markers
   * clear, to be re-detected.
   */
  _retargetViews() {
    const inPlay = new Set(this._linkedGates);
    for (const [gate, faces] of [...this._views]) {
      if (!faces) {
        this._views.delete(gate);
        continue; // eslint-disable-line no-continue
      }
      for (const view of faces.values()) {
        const area = view.neighborArea;
        view.setScene(area === this._activeArea ? this._mainScene : area.scene);
        if (!inPlay.has(gate)) view.setVisible(false);
      }
    }
  }

  /**
   * @param {Gate} gate
   * @param {string} [sourceFacing] - which face of `gate` the view renders
   *   on (the player's current side); defaults to the gate's facing
   * @returns {PortalView | null | undefined} null = permanently not
   *   renderable (dangling link — the gate stays an ordinary gate);
   *   undefined = neighbor area not loaded yet.
   */
  _createView(gate, sourceFacing = gate.facing) {
    const { puzzleId } = gate.link;
    const neighbor = this._areas.get(puzzleId) || this._scenery.get(puzzleId);
    if (!neighbor) return undefined;
    const partner = neighbor.entityManager
      .getByType('gate')
      .find((g) => g.gateId === gate.link.gateId);
    if (!partner) return null;
    // A same-puzzle door's "neighbor" is the ACTIVE area, whose content
    // group lives in the main scene (Area.scene is empty while active) —
    // render the main scene through the doorway instead.
    const sceneOverride = neighbor === this._activeArea ? this._mainScene : null;
    // Entry face -> exit face: looking into the north end shows out the
    // partner's south end (a translation) — unless the pair TURNS (doorTurn):
    // then every face by the same quarter turns, matching where walking
    // through lands you
    const partnerFacing = turnedFacing(
      OPPOSITE_FACING[sourceFacing] || 'south',
      doorTurn(gate, partner)
    );
    return new PortalView(gate, partner, neighbor, {
      sceneOverride,
      sourceFacing,
      partnerFacing,
    });
  }

  /**
   * Commit the crossing INTO `gate` (called the moment the player steps
   * into its commit zone): swap the ACTIVE area pointer to the partner's
   * and translate the player to the SAME offset in the partner's cell —
   * the two cells are one room with two addresses, and entering means the
   * player now stands at the DESTINATION address, heading untouched. The
   * neighbor keeps the exact state seen through the doorway, and the world
   * clock keeps running.
   *
   * No-soft-lock: a partner walled in on EVERY side would trap its
   * occupant, so entry refuses to commit instead — the cell stays plain
   * walkable space and the player backs out the way they came.
   * @param {Gate} gate
   * @param {object} [options]
   * @param {boolean} [options.back] - a step back out the way they came
   *   (stepBack): the same swap, but they stand on the near side after it
   */
  async _cross(gate, { back = false } = {}) {
    this._transitioning = true;
    // The side of the cell toward where they come from
    const { position } = gameState.player;
    const side =
      (this._insideDoor && this._insideDoor.gate === gate && this._insideDoor.side) ||
      sideOf({ x: position.x - gate.position.x, z: position.z - gate.position.z });
    const { puzzleId, gateId } = gate.link;

    let neighbor = this._areas.get(puzzleId);
    if (!neighbor) {
      const generation = this._generation;
      try {
        const data = await PuzzleLoader.load(puzzleId);
        if (generation !== this._generation) return; // the world was left meanwhile
        if (!this._areas.has(puzzleId)) {
          this._addArea(PuzzleLoader.buildArea(data));
          this._rebuildDoors();
        }
        neighbor = this._areas.get(puzzleId);
      } catch {
        if (generation !== this._generation) return;
        // Unloadable neighbor: leave the gate inert rather than crash the game
        this._linkedGates = this._linkedGates.filter((g) => g !== gate);
        this._transitioning = false;
        return;
      }
      // Ask afresh: while it loaded the player could take a key of this very
      // door, which shuts it, or walk off
      if (!gate.isOpen || !this._playerInCell(gate, DOORWAY_COMMIT_DEPTH)) {
        this._transitioning = false;
        return;
      }
    }

    const partner = neighbor.entityManager.getByType('gate').find((g) => g.gateId === gateId);
    if (!partner) {
      // Dangling link (partner renamed/deleted): disable this door
      this._linkedGates = this._linkedGates.filter((g) => g !== gate);
      this._transitioning = false;
      return;
    }

    if (!this._anyExitClear(neighbor, partner)) {
      // Never teleport into a trap (authoring error): occupy the cell
      // without committing so entry doesn't retry every frame; re-arms
      // when the player steps back out. No crossing happened, so backing
      // out must NOT consume the opening.
      this._insideDoor = { gate, crossed: false };
      this._transitioning = false;
      return;
    }

    // Preserve the player's offset within the doorway cell — but CLAMP it so
    // their body lands fully inside the destination cell: if a wall sits
    // flush behind the partner (e.g. a door on a grid-edge row against the
    // perimeter), an unclamped offset wedges the player into it — and the
    // per-frame walk step is smaller than the overlap, so they can never
    // escape. The commit waits until the body is in the cell
    // (DOORWAY_COMMIT_DEPTH), so this moves them by a hair at most: when it
    // fired earlier, the clamp threw them forward two steps in one frame.
    const maxOffset = WORLD_SCALE / 2 - PLAYER_COLLISION_RADIUS - LANDING_CLEARANCE;
    const clamp = (v) => Math.max(-maxOffset, Math.min(maxOffset, v));
    let offset = {
      x: clamp(gameState.player.position.x - gate.position.x),
      z: clamp(gameState.player.position.z - gate.position.z),
    };
    // A pair that turns (doorTurn) turns the player with it: offset and heading
    if (doorTurn(gate, partner)) {
      const m = portalMapping(gate.position, gate.facing, partner.position, partner.facing);
      const p = m.map({
        x: gate.position.x + offset.x,
        y: gate.position.y,
        z: gate.position.z + offset.z,
      });
      offset = { x: clamp(p.x - partner.position.x), z: clamp(p.z - partner.position.z) };
      if (gameState.camera && Array.isArray(gameState.camera.viewCenter)) {
        gameState.camera.viewCenter = [
          gameState.camera.viewCenter[0] + turnAngle(gate.facing, partner.facing),
          gameState.camera.viewCenter[1],
        ];
      }
    }

    this._setActiveArea(neighbor);

    gameState.player.position = {
      x: partner.position.x + offset.x,
      y: partner.position.y + EYE_HEIGHT,
      z: partner.position.z + offset.z,
    };
    gameState.player.elevation = Math.round(partner.position.y / ELEVATION_HEIGHT);
    syncCameraToPlayer(gameState.player.position);

    this._afterActiveChange();
    // The player now occupies the DESTINATION face; crossing re-arms once
    // they walk fully out of its cell
    this._insideDoor = {
      gate: partner,
      crossed: !back,
      side: turnedFacing(side, doorTurn(gate, partner)),
    };
    // Callback gets the destination puzzle AND the arrival gate — an
    // `ending: true` arrival gate triggers the thanks-for-playing overlay
    if (this._onCrossed) this._onCrossed(neighbor.puzzle, partner);
  }

  /**
   * Travel to a waystone tile (the deployable waystone gate's arrival —
   * see core/DeployManager): place the player ON the tile at
   * `target.position` in `target.puzzleId`, loading and swapping to that
   * area if it isn't the active one. Landing on the tile fires it as usual
   * (it stays the active waystone). The ONE world clock keeps
   * running — this is a crossing without a door, not a rebuild.
   * @param {{puzzleId: string, position: {x,y,z}}} target
   * @returns {Promise<boolean>} false if the target area can't be loaded
   */
  async teleportToWaystone(target) {
    if (!target || !target.puzzleId || this._transitioning) return false;

    const arrive = (area) => {
      gameState.player.position = {
        x: target.position.x,
        y: target.position.y + EYE_HEIGHT,
        z: target.position.z,
      };
      gameState.player.elevation = Math.round(target.position.y / ELEVATION_HEIGHT);
      syncCameraToPlayer(gameState.player.position);
      return area;
    };

    if (this._activeArea && this._activeArea.id === target.puzzleId) {
      arrive(this._activeArea);
      return true;
    }

    this._transitioning = true;
    let area = this._areas.get(target.puzzleId);
    if (!area) {
      try {
        const data = await PuzzleLoader.load(target.puzzleId);
        area = PuzzleLoader.buildArea(data);
        this._addArea(area);
      } catch {
        // Unloadable destination: stay put rather than crash the game
        this._transitioning = false;
        return false;
      }
    }

    this._setActiveArea(area);
    arrive(area);
    this._insideDoor = null; // not standing in any doorway after a jump
    this._afterActiveChange(); // rebuilds neighbors/doors; clears _transitioning
    // Same refresh path as a doorway crossing (hints re-arm, UI updates);
    // no arrival gate — a waystone jump can never be an ending
    if (this._onCrossed) this._onCrossed(area.puzzle, null);
    return true;
  }

  /**
   * The other face of `gate`'s door (Gate hears with both: one door, two
   * ears), or null while it has none loaded.
   * @param {Gate} gate
   * @returns {?Gate}
   */
  partnerOf(gate) {
    const door = this._doorOf.get(gate);
    if (!door) return null;
    return door.gateA === gate ? door.gateB : door.gateA;
  }

  /**
   * True if at least one side of the partner gate is open floor to walk out.
   * A face shut by a take is left by its facing side only
   * (CollisionDetector.shutGateBlocks).
   */
  _anyExitClear(area, partnerGate) {
    const facing = FACING_VECTORS[partnerGate.facing];
    if (partnerGate.shutByTake && facing) return !this._exitBlocked(area, partnerGate, facing);
    return Object.values(FACING_VECTORS).some((v) => !this._exitBlocked(area, partnerGate, v));
  }

  /** True if the cell one step from the partner gate along `v` is not open floor. */
  // eslint-disable-next-line class-methods-use-this
  _exitBlocked(area, partnerGate, v) {
    // Off the level (an older level's perimeter, or past a tile-built
    // level's floor) is always blocked
    if (partnerGate.gridPosition && area.elevationGrid) {
      const gx = partnerGate.gridPosition.x + v.x;
      const gz = partnerGate.gridPosition.z + v.z;
      if (!area.elevationGrid.inBounds(gx, gz)) return true;
    }
    const cx = partnerGate.position.x + v.x * WORLD_SCALE;
    const cz = partnerGate.position.z + v.z * WORLD_SCALE;
    const cy = partnerGate.position.y;
    return area.entities.some(
      (e) =>
        (e.type === 'wall' || e.type === 'gate' || e.type === 'fountain') &&
        Math.abs(e.position.x - cx) < WORLD_SCALE / 2 &&
        Math.abs(e.position.z - cz) < WORLD_SCALE / 2 &&
        Math.abs(e.position.y - cy) < ELEVATION_HEIGHT / 2
    );
  }
}

// Singleton (mirrors ListeningManager)
const portalManager = new PortalManager();
export default portalManager;
