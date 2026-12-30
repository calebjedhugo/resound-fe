// World scale: 1 grid unit = 3 world units
// This allows grid coordinates (0-64) to map to comfortable world space (0-192)
export const WORLD_SCALE = 3;

// How near a creature must be for the pole to take it (world units, eye to
// body): the same for every creature, however far it carries (ruled
// 2026-12-29; it was half the creature's audible range)
export const ABSORB_RANGE = 7.5;

// How many creatures the player can carry, a slot each (core/Tape)
export const TAPE_SLOT_CAP = 16;

// Creature movement constants
// Default max speed matches player running speed (8 units/sec)
export const DEFAULT_CREATURE_MAX_SPEED = 8.0;

// Default creature size (radius in world units)
export const DEFAULT_CREATURE_SIZE = 0.9;

// The creature's ball-lightning VISUAL floats this far above resting on its
// floor (world units; entities/CreatureLook adds a gentle bob on top).
// Visual only: physics position, collision and elevation never see it.
export const CREATURE_HOVER_HEIGHT = 0.35;

// The player's eye: this high over the floor they stand on, and the lens
// the game sees through (resoundModules/playerControls/motion's camera;
// core/playerView). The editor's Play glides its camera onto exactly this
// eye and lens, so its last frame is the game's first
export const EYE_HEIGHT = 1.8;
export const VIEW_FOV = 75; // degrees, vertical
export const VIEW_NEAR = 0.1;
export const VIEW_FAR = 500;

// Player size (radius in world units, for force calculations)
export const PLAYER_SIZE = 0.5;

// Player collision radius for movement (world units) — shared by motion.js,
// the test harness's movement integrator, and Gate's occupant check (a door
// may not close while the player's body still overlaps its box)
export const PLAYER_COLLISION_RADIUS = 0.4;

// Pushing creatures (core/CreaturePush, Creature.push): a push is taken in
// steps of at most this (world units), the player's sweep for creatures to
// push likewise. Far under the 3-unit wall/gate box and any creature +
// player body (0.4 + 0.9), so no push ever carries a creature through a
// wall, nor a long player step skips a creature it should push
export const PUSH_MAX_STEP = 0.25;

// How far past contact a push leaves the creature (world units), so the
// player's own collision pass after it never reads float rounding as overlap
export const PUSH_CLEARANCE = 1e-6;

// How deep INTO an open doorway cell the player must step before the
// crossing commits (world units, inset from the cell edge). Hysteresis:
// jitter on the cell boundary must never flicker the world back and forth —
// committing needs a real step in, and re-arming needs a full step out.
// It is the player's whole body in the cell: any sooner and the crossing has
// to throw them forward to fit them in (a jolt, 2026-12-27). (A hair less, so
// a body sliding along the doorway's jamb still commits.)
export const DOORWAY_COMMIT_DEPTH = PLAYER_COLLISION_RADIUS - 0.005;

// Deceleration factor applied each physics pass (0-1)
// Lower = faster deceleration. Applied as: velocity *= factor
export const CREATURE_DECELERATION = 0.85;

// A coasting creature's velocity component below this (units/sec) is spent:
// the pass zeroes it, so the creature comes to REST (left alone, the decay
// sticks at ~1.5e-323 and never reaches 0). What the rest of the coast would
// have moved it is under 6 × this × deltaTime: < 1e-10 units at 60 fps
export const CREATURE_REST_VELOCITY = 1e-9;

// Creature physics runs this many force+integration passes per frame, each
// with the full frame deltaTime. The game loop historically updated entities
// twice per frame; every playtested movement value (max speed, deceleration,
// force strengths) was tuned under that cadence, so the double pass is kept
// deliberately. Changing this changes creature feel — designer ruling + retune
// required (see DESIGN.md "Creature movement integration").
export const CREATURE_PHYSICS_PASSES = 2;

// Force strength for attraction/repulsion (units/sec per consonant/dissonant source)
// Applied continuously every frame while harmonies exist
export const ATTRACTION_FORCE_STRENGTH = 15.0;
export const REPULSION_FORCE_STRENGTH = 15.0;

// Doorway sound model (cross-area gate links, portal stage 3)
// Sound crossing a linked-gate seam travels listener -> gate plus
// partner-gate -> source, respecting the SOURCE's audible range. A CLOSED
// door still leaks, muffled: this many extra world units of effective
// distance are added to the path. Tuned so a source one cell from the door
// (~3 units) still reaches a listener near the other face (3 + 6 = 9 < the
// default 15-unit range) — completing a song by singing on BOTH sides of a
// closed door is a designed puzzle element.
export const CLOSED_DOOR_LEAK_DISTANCE = 6.0;

// Sound through a wall counts as having come this many units farther for every
// unit of wall on its way (core/soundPath): one wall, a cell thick, is two
// cells of air
export const WALL_DAMPING = 2;

// How loud a voice is (core/utils getDistanceVolume): its gain at the edge of
// its range by 1/distance alone. Raises or lowers every voice alike
export const HEARING_FLOOR = 0.125;
// The player hears a voice this many units farther than it acts (gates, other
// creatures: its range), so whatever a voice acts on, the player a few steps
// from it hears that voice; much past that it is not theirs to hear
export const HEARING_MARGIN = 15;
// ...and the distance (units, eye to creature) at which it is loudest: about
// as near as the player's body gets
export const VOICE_NEAR = 2;

// Height of one elevation level in world units
// Equal to WORLD_SCALE so one elevation step = one grid cell vertically
export const ELEVATION_HEIGHT = 3.0;

// A wall stands one storey tall, so its top is the floor of the storey above
// (a tile-built level walks on it: ElevationGrid.addWallTops)
export const WALL_HEIGHT = ELEVATION_HEIGHT;

// Maximum elevation difference (in levels) at which entities still collide
// Entities more than this apart vertically are on different floors and pass through each other
export const ELEVATION_COLLISION_THRESHOLD = 0.5;

// The pole (core/AbsorbManager, entities/PoleLook; ruled 2026-11-23): R
// absorbs a creature into the cursor slot, Space releases the cursor slot's
// creature this far ahead along the camera heading (world units).
export const RELEASE_DISTANCE = 2.5;

// A released creature's first note sounds on the beat Space was pressed on
// (ruled 2026-11-23): a press this little (in BEATS) past a beat counts as
// that beat and sounds at once, the rest of its song snapped back onto the
// grid; a later one waits for the next beat. The tape's playback start used
// the same grace, kept under the matcher's 0.13-beat tolerance.
export const RELEASE_LATE_GRACE_BEATS = 0.1;

// Puzzle JSON entity types that were renamed: the old string still loads
// (POC levels and saved levels keep it), and the editor writes the new one.
// The cleanser became the WAYSTONE (2026-11-23: it no longer cleans anything).
export const ENTITY_TYPE_ALIASES = Object.freeze({ cleanser: 'waystone' });

/** A puzzle entity's type under its current name (ENTITY_TYPE_ALIASES). */
export const entityTypeOf = (type) => ENTITY_TYPE_ALIASES[type] || type;

// The step out of a gate's cell across its facing side (north = -z)
export const FACING_STEP = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
