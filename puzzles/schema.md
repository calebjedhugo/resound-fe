# Puzzle JSON Schema

This document defines the structure for Resound puzzle files.

## Puzzle Structure

```json
{
  "id": "string",                    // Unique puzzle identifier (e.g., "test-001")
  "name": "string",                  // Display name (e.g., "First Steps")
  "difficulty": number,              // 1 (Easy), 2 (Medium), 3 (Hard)
  "gridSize": number,                // OLDER levels only (no `tiles`): grid dimension. A
                                     // tile-built level has no grid and no gridSize
  "tempo": number,                   // BPM (typically 120)
  "tempoPath": [                     // OPTIONAL: the pulse by PLACE (see "Tempo path")
    { "at": [number, number], "tempo": number }
  ],
  "clapDisplacement": "string",      // RETIRED 2026-11-23 (clapping removed): ignored if present,
                                     // never written by the editor
  "teaches": ["string"],             // OPTIONAL: key-hint verbs this puzzle teaches — any of
                                     // "move", "record" (the R absorb hint since 2026-11-23),
                                     // "playback" (the Space release hint since 2026-11-23),
                                     // "deploy" (the G waystone gate). "slots", "delete" and
                                     // "clap" are retired (accepted, show nothing).
                                     // Hints for these verbs are ACTIVE in this puzzle; each
                                     // retires ONCE PERFORMED for the rest of the playthrough
                                     // (ruled 2026-07-16 — doorway crossings never re-arm; a
                                     // fresh world entry resets). [] = no hints here. Omitted =
                                     // every hint eligible (dev/legacy levels). The editor
                                     // preserves this field through open/save.
  "playerStart": {                   // Player starting position (grid coordinates)
    "x": number,                     // Grid X
    "y": number,                     // Elevation level (integer, 0 = ground)
    "z": number,                     // Grid Z
    "facing": "string"               // Optional: the way the player looks at the start —
                                     // "north" (default, omitted), "east", "south", "west"
  },
  "tiles": [                         // The level's floor: EXACTLY these cells (see
    {                                //   "Floor tiles"). The editor always writes it.
      "elevation": number,           // Storey (integer, 0 = ground; negative = a subfloor)
      "x1": number, "z1": number,    // Min corner (grid cells; negative allowed)
      "x2": number, "z2": number     // Max corner (inclusive)
    }
  ],
  "floors": [                        // OLDER levels only (no `tiles`): elevated regions
    {
      "elevation": number,           // Elevation level (integer, 1+)
      "x1": number,                  // Grid X of min corner
      "z1": number,                  // Grid Z of min corner
      "x2": number,                  // Grid X of max corner
      "z2": number                   // Grid Z of max corner
    }
  ],
  "entities": [                      // Array of game entities
    {
      "type": "string",              // Entity type: "creature", "gate", "fountain",
                                     // "wall", "ramp", "waystone" ("cleanser" loads as one)
      "id": "string",                // Gates only: stable id, unique within the puzzle
                                     // (e.g., "east-door"). Auto-assigned by the editor.
      "facing": "string",            // Gates only: doorway plane — "north", "south",
                                     // "east", "west" (default "north"). Doors are
                                     // omnidirectional at runtime (any side walks
                                     // through); the editor no longer exposes this.
      "link": {                      // Gates only, OPTIONAL: portal to a gate in another puzzle
        "puzzleId": "string",        // Target puzzle id
        "gateId": "string"           // Target gate's stable id in that puzzle
      },
      "alwaysOpen": boolean,         // Gates only, OPTIONAL: this face is permanently
                                     // open (never closes, no performance needed).
                                     // On one side of a linked pair = a ONE-WAY door
                                     // (mirroring is skipped for such pairs).
      "mode": "string",              // Gates only, OPTIONAL: "chord" (see "Gate fields")
      "earRange": number,            // Gates only, OPTIONAL: hears no farther than this
      "turns": boolean,              // Gates only, OPTIONAL: this door turns the player
      "ending": boolean,             // Gates only, OPTIONAL: arriving through this
                                     // gate (as a crossing destination) ends the demo
                                     // — the dismissible thanks-for-playing overlay
                                     // appears (ui/EndingOverlay.js).
      "position": {
        "x": number,                 // Grid X
        "y": number,                 // Elevation level (integer)
        "z": number                  // Grid Z
      },
      "data": {                      // Entity-specific data (for creatures)
        "song": [                    // Array of notes/chords
          { "pitch": "string", "length": "string" }  // Single note
          // OR
          [{ "pitch": "string", "length": "string" }] // Chord
        ],
        "interval": number,          // Beats between song STARTS (creatures only); under the song's length: back to back, the song's length rounded up to a beat
        "audibleRange": number,      // Audio range in world units (creatures only)
        "phase": number, "drone": boolean, "size": number, "maxSpeed": number,
        "ambient": boolean, "ambientAfter": ..., "ambientLock": number,
                                     // all OPTIONAL: see "Creature fields"
        "clapDisplacement": "string" // RETIRED 2026-11-23: ignored if present
      },
      "song": [                      // For gates and fountains (different format)
        { "pitch": "string", "length": "string" }
        // OR
        [{ "pitch": "string", "length": "string" }] // Chord
      ],
      // Any note (or chord member) may also carry:
      //   "dotted": true | 2           // one dot (x1.5) or a double dot (x1.75)
      //   "tie": "start" | "continue" | "stop"  // per note: held into the same
      //                                // pitch in the next entry (one sound;
      //                                // gates match it as one held note)
      "direction": "string"          // For ramps: "north", "south", "east", "west"
    }
  ]
}
```

A position may be fractional for a creature (it stands off its cell's centre,
which must have floor). The editor keeps every field it has no control for.

### Creature fields (all in `data`, all optional)

| Field | Default | Meaning |
|---|---|---|
| `phase` | 0 | The beat (modulo its period) its songs start on |
| `drone` | false | Holds its one pitch without end; `interval` and `phase` mean nothing |
| `size` | 0.9 | Body radius, world units |
| `maxSpeed` | 8 | Top drift speed, units/s. 0 = HEAVY: no harmony moves it, a push does |
| `ambient` | false | Sings for the player only: no gate hears it, no force, no body, never taken |
| `ambientAfter` | none | Ambient only: hidden and silent until this gate has once opened: a gate id of this level, or `{ "puzzleId", "gateId" }` |
| `ambientLock` | its period | With `ambientAfter`: its first song starts on the next beat on `phase` modulo this (4 = the next bar) |

### Gate fields (at the gate's root, all optional)

| Field | Default | Meaning |
|---|---|---|
| `mode` | timed | `"chord"`: opens once exactly its song's pitches have sounded together for a beat, nothing else in its ear; rhythm ignored |
| `earRange` | none | World units: hears a source within the smaller of the source's range and this. Caps this face only |
| `turns` | false | With both faces of a door saying so, a crossing turns the player by the angle between their `facing`s |

A gate's `song` may be `{ "voices": [{ "id", "clef"?, "notes": [...] }] }`: parts
sounding together, each as long as the others. They are drawn two to a staff,
braced. A song of rests only belongs on an `alwaysOpen` face (a doorway).

### Tempo path

`tempoPath` lists points (`at`: grid x, z) with a tempo each: the pulse where
the player stands is the tempo at the nearest point of that polyline
(interpolated along it, held past its ends). `tempo` is then only the tempo a
world entered here starts at.

### Waystone (`type: "waystone"`; old name `"cleanser"`)

A walkable floor tile. Stepping onto it (edge-triggered on entry) makes it
the ACTIVE waystone — its ring turns gold, one world-wide — and the place the
player's G gate (the waystone gate) leads back to. Only needs a `position`;
it takes no `song` or `data`. It gently pulses as a wordless "this does
something" affordance. It was the CLEANSER until 2026-11-23 (it emptied the
tape); it cleans nothing now. Files that say `"type": "cleanser"` (the POC
levels, older saves) load as a waystone; the editor saves `"waystone"`.

## Floor tiles (since 2026-11-24)

A level with a `tiles` array has exactly the floor the designer built: no
implicit ground, no grid, no perimeter walls. Each entry is an inclusive
rectangle of built cells at one storey (`x1=4, x2=6` covers cells 4, 5, 6),
anywhere — negative cells included. The editor keeps the floor as single
cells and packs them into rectangles on save (row runs, stacked runs
merged; deterministic), so a built room is one line. Rectangles may
overlap (a cell counts once).

- **Walls** are only the `wall` entities the designer placed. A wall is
  one storey tall, and its TOP is floor: a wall at `position.y` N makes
  its cell walkable at N + 1 (entities and the spawn may stand there with
  no tile; a tile there would be stacked, so the editor never writes one).
  Joined walls draw as one solid.
- **Storeys are independent**: a cell may carry tiles at several storeys
  (you walk under the upper one), or an upper tile with nothing beneath.
- **Subfloors**: a storey may be NEGATIVE — below the ground (the editor
  goes from -9 to 9). Everything works there as on any storey: entity
  `position.y`, `playerStart.y` and a ramp's lower storey may be negative
  (a ramp at `y: -1` joins -1 to 0).
- **Every exposed tile edge looks the same** at every storey: the slab's
  thickness and a pale edge line wherever its side meets empty space or a
  lower / higher floor (not where a ramp arrives or a wall stands).
- **The edge of built floor stops a mover** the way a storey's cliff edge
  does: a cell with no tile at your storey has no walkable level there.
- Every entity and the player spawn must stand on a tile at its own
  `position.y` (the editor builds one under anything placed; the validator
  errors otherwise). A ramp's high end should lead onto a tile one storey up
  (a warning).
- `gridSize` and `floors` are not written (and ignored if present).

```json
"tiles": [
  { "elevation": 0, "x1": -2, "z1": -2, "x2": 2, "z2": 2 },
  { "elevation": 1, "x1": 0, "z1": -5, "x2": 0, "z2": -4 }
]
```

**Older levels (no `tiles`)** load as they always have (their walls are
not walkable on top; they are drawn one storey tall and seamless now): elevation 0 over the
whole `gridSize` square, the `floors` regions below on top, and perimeter
walls generated just outside the grid (rows/columns -1 and `gridSize`). The
editor opens such a level as tiles (the grid, its regions, the perimeter
ring) plus those perimeter walls as ordinary walls, and saves it in the new
shape — it plays the same.

## Elevation System

### Floors (older levels only)

The `floors` field defines rectangular regions at non-zero elevations. The base floor (elevation 0) covers the entire grid implicitly.

| Field       | Type    | Description                                |
|-------------|---------|--------------------------------------------|
| `elevation` | integer | Elevation level (1+). 0 is implicit.       |
| `x1`        | integer | Grid X of the region's min corner          |
| `z1`        | integer | Grid Z of the region's min corner          |
| `x2`        | integer | Grid X of the region's max corner          |
| `z2`        | integer | Grid Z of the region's max corner          |

Regions are inclusive on both ends: `x1=4, x2=6` covers grid cells 4, 5, and 6.

**Overlap rule:** When multiple floor regions cover the same cell, the highest elevation wins.

**Backward compatibility:** Omitting `floors` (or providing an empty array) means the entire grid is elevation 0. A level with `tiles` ignores `floors`.

### Entity Position `y` Field

The `y` field in entity positions represents **elevation level** (integer), not world-space Y. PuzzleLoader converts it to world-space: `worldY = y * ELEVATION_HEIGHT` (where `ELEVATION_HEIGHT = 3.0`).

All existing puzzles use `y: 0`, which works unchanged. A tile-built level may use negative levels (subfloors).

### Player Start `y` Field

`playerStart.y` is the starting elevation level. The player's initial eye-height Y becomes `y * ELEVATION_HEIGHT + 1.8`.

`playerStart.facing` is the way the player looks when the level starts (level, no pitch): north = -z (the default when absent), east = +x, south = +z, west = -x (`core/playerView` `spawnYaw`). Only a world entry at the spawn reads it (`PuzzleLoader.placePlayerAtStart`); a door crossing never does.

### Ramps

Ramps connect adjacent elevation levels. A ramp's `position.y` is its **lower elevation** (e.g., `y: 0` connects elevation 0 to 1).

The `direction` field indicates which edge is the **high end**:

| Direction | Low Edge (enters from) | High Edge (exits to) |
|-----------|------------------------|----------------------|
| `north`   | South edge             | North edge           |
| `south`   | North edge             | South edge           |
| `east`    | West edge              | East edge            |
| `west`    | East edge              | West edge            |

**Connectivity rules:**
- Low end connects to floor at the ramp's elevation level
- High end connects to floor at elevation level + 1
- Puzzle designers must ensure matching floor (tiles, or an older level's regions) exists adjacent to each ramp end

**Movement rules:**
- Players and creatures can traverse ramps to change elevation
- Movement between different elevation levels is blocked without a ramp
- Elevation boundaries act as implicit walls, and so does the edge of a tile-built level's floor
- From one ramp onto another: allowed where their surfaces are at most one storey apart (two storeys apart is a wall)

**Chains:** ramps climbing several storeys stack: each ramp's `position.y` is one more than the last's, on the cell the last one's high end leads onto, rising the same way (a ramp at `y: 0` rising north at z 5, then `y: 1` rising north at z 4, then `y: 2` at z 3). Each stands on its own tile at its `y`. A second ramp left on the SAME `y` starts a storey below the first's top. The editor builds chains this way (R past a ramp's top).

## Gate Links (Portals)

A gate may carry a `link` referencing a gate in **another puzzle** — the gate
becomes a door between the two areas. While such a gate is open, the target area is visible through the doorway and walking through
transitions the player there, arriving at the linked partner gate.

A link may also target a gate in the **same puzzle** (an in-level teleport
door): the two gates form one door with the same rules. A gate can never
link to **itself** (validation error).

A wall in a cell beside one face (along the wall it is set in) also stands
beside the other face when the game loads the level, unless something is
there already or the two faces' walls run different ways.

- **`id` (stable gate id):** unique within its puzzle, required for a gate to
  be linked to. The editor auto-assigns `gate-N` ids (renameable). Hand-authored
  files without gate ids get ids assigned on first editor save.
- **`facing`:** which face of the gate's cell is the doorway plane. Determines
  the portal render surface and the exit direction when crossing.
- **Links are bidirectional:** if puzzle A's `east-door` links to puzzle B's
  `west-door`, B's `west-door` links back to A's `east-door`. The editor keeps
  both files in sync automatically; do not hand-author one-way links.
- **The world graph is derived**, not stored: scanning all puzzle files' links
  yields the graph of gate-connected areas (used for on-demand area loading).
- **Tempo may differ** across linked puzzles: they share one clock, and the
  pulse glides half way at the door. The editor warns on a mismatch of tempo
  or key.
- **A linked pair shares one song**: both gates of a link carry the SAME
  `song` (the pair is one door — it mirrors its open state at runtime). The
  editor unifies songs at link time and errors when a same-puzzle pair's
  songs drift.
- **`alwaysOpen` faces are exempt from mirroring**: a pair with a
  permanently-open face is a ONE-WAY door — each face keeps its own
  openness. Crossing requires the face you enter to be open.
- **A pair shares its EARS (ruled 2026-07-11)**: a sound within
  source-range of EITHER face corrupts (and can complete) the door's
  matching, with no leak penalty between the two faces of the same door. A
  continuous singer beside one face therefore jams the door from BOTH
  sides.

## Note Format

Notes should be in scientific pitch notation:
- Format: `[Note][Accidental]?[Octave]`
- Examples: `C4`, `C#4`, `Db4`, `A4`
- Range: Typically C4-C5

## Rhythm Format

Rhythms are expressed as fractions:
- `1/1` = Whole note
- `1/2` = Half note
- `1/4` = Quarter note
- `1/8` = Eighth note

## Example

See the puzzle `test-001` for a basic single-floor puzzle, or `elevation-demo` for a multi-elevation one (puzzles live in the dev database: `node scripts/puzzles.mjs export test-001`).
