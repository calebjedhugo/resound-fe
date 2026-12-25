import gameState from 'core/GameState';
import memoizeOnEntityList from 'core/entityListMemo';
import {
  ELEVATION_HEIGHT,
  ELEVATION_COLLISION_THRESHOLD,
  FACING_STEP,
  PLAYER_COLLISION_RADIUS,
} from 'core/constants';

// Fountain collision radius — matches the radius-1.5 cylinder in Fountain.createMesh
const FOUNTAIN_COLLISION_RADIUS = 1.5;

// Wall and gate boxes are 3x3 (they fill their cell)
const BOX_HALF_SIZE = 1.5;

// How far a static blocker's footprint reaches from its centre, and the
// margin on the cheap reject in checkCollision (so float rounding in the
// exact tests is never what decides)
const STATIC_REACH = Math.max(BOX_HALF_SIZE, FOUNTAIN_COLLISION_RADIUS);
const REJECT_SLACK = 0.5;

// Per entity list, what a collision query walks: the STATIC blockers
// (walls, gates, fountains, the deployed waystone gate — nothing ever moves
// one; a gate's open state is still read per query) with their centres packed flat for a cheap reject,
// and the creatures, which move, as they are. Everything else never blocks.
const blockersOf = memoizeOnEntityList((entities) => {
  const statics = [];
  const centres = [];
  const creatures = [];
  for (const entity of entities) {
    if (entity.type === 'creature') {
      // E14 (round 25): an ambient voice is no body (nothing collides with it or pushes it)
      if (!entity.ambient) creatures.push(entity);
    } else if (
      entity.type === 'wall' ||
      entity.type === 'gate' ||
      entity.type === 'fountain' ||
      entity.type === 'waystone-gate'
    ) {
      statics.push(entity);
      centres.push(entity.position.x, entity.position.z);
    }
  }
  return { statics, centres: Float64Array.from(centres), creatures };
});

/**
 * CollisionDetector - Handles collision detection between entities
 */
class CollisionDetector {
  /**
   * Get the elevation level for a world position using the elevation grid and ramps.
   * @param {Object} position - World position {x, y, z}
   * @param {?Area} area - the area whose grid applies (defaults to the
   *   player's/active area — every area simulates against its OWN floor plan)
   * @returns {number} Elevation level (integer on flat floors, fractional on ramps)
   */
  static getElevationForPosition(position, area = null) {
    const elevationGrid = area ? area.elevationGrid : gameState.elevationGrid;
    if (!elevationGrid) return 0;
    const grid = elevationGrid.worldToGrid(position.x, position.z);
    const ramp = elevationGrid.getRamp(grid.x, grid.z);
    if (ramp) {
      const rampY = ramp.getYAtPosition(position.x, position.z);
      if (rampY !== null) return rampY / ELEVATION_HEIGHT;
    }
    // Derive the layer from the position's actual height, not the cell's top
    // floor — an entity UNDER an elevated slab is on the ground layer. A
    // subfloor (a storey below the ground) is a negative level, like any other
    return Math.floor((position.y + 0.001) / ELEVATION_HEIGHT);
  }

  /**
   * Check if a circular entity (player/creature) collides with any blocking entities
   * @param {Object} position - Position to check {x, y, z}
   * @param {number} radius - Radius of the entity
   * @param {string} ignoreId - Entity ID to ignore (self). Non-null means
   *   the mover is a CREATURE (the player reports null): every gate is a
   *   wall to it (see overlapsBlocker)
   * @param {?Area} area - the mover's area: collision is strictly area-local
   *   (a neighbor's entities can never block a mover here). Defaults to the
   *   player's/active area.
   * @param {?Object} fromPosition - the mover's CURRENT (pre-move) position.
   *   When given, a closed gate whose box the mover already overlaps lets
   *   them out, never through (shutGateBlocks, enteringGate).
   * @param {?{ignorePlayer?: boolean, ignoreCreatures?: boolean}} rules -
   *   pushing (core/CreaturePush): a PUSHED creature's `ignorePlayer`
   *   leaves the player's body out (the pusher moves on after it); the
   *   player's `ignoreCreatures` asks where they would go with no creature
   *   in the way (the path a push follows). Null for every ordinary move.
   * @returns {boolean} True if collision detected
   */
  static checkCollision(
    position,
    radius,
    ignoreId = null,
    area = null,
    fromPosition = null,
    rules = null
  ) {
    const entities = area ? area.entities : gameState.entities;

    // Creatures collide with the PLAYER's body (symmetric with the player
    // colliding with creatures): a lured creature parks at contact distance
    // instead of entering the player's space — overlapping bodies wedge the
    // player unrecoverably, since every escape move still collides. Only
    // meaningful in the player's own area (coordinates are per-area), and
    // only for creature movers (the player reports ignoreId null).
    if (
      ignoreId !== null &&
      !rules?.ignorePlayer &&
      (!area || area === gameState.activeArea) &&
      this.checkCircleCircleCollision(
        position,
        radius,
        gameState.player.position,
        PLAYER_COLLISION_RADIUS
      )
    ) {
      const sameLevel =
        Math.abs(
          this.getElevationForPosition(position, area) - (gameState.player.elevation || 0)
        ) <= ELEVATION_COLLISION_THRESHOLD;
      if (sameLevel) return true;
    }

    // Check against the blocking entities (indexed loops: this runs for
    // every candidate move of every mover, every frame). A static blocker
    // whose centre is beyond its reach on either axis cannot touch the mover,
    // so most of the list costs two subtractions.
    const { statics, centres, creatures } = blockersOf(entities);
    const reach = STATIC_REACH + Math.abs(radius) + REJECT_SLACK;
    for (let i = 0; i < statics.length; i += 1) {
      if (
        Math.abs(position.x - centres[2 * i]) < reach &&
        Math.abs(position.z - centres[2 * i + 1]) < reach &&
        this.blocksOnLayer(statics[i], position, radius, ignoreId, area, fromPosition)
      ) {
        return true;
      }
    }
    if (rules?.ignoreCreatures) return false;
    for (let i = 0; i < creatures.length; i += 1) {
      if (this.blocksOnLayer(creatures[i], position, radius, ignoreId, area, fromPosition)) {
        return true;
      }
    }

    return false;
  }

  /**
   * The creatures that block the PLAYER's body at `position` (exactly the
   * ones checkCollision would stop them on: same overlap, same layer), in
   * the player's/active area. Core/CreaturePush pushes these.
   * @param {Object} position - the player's candidate position {x, y, z}
   *   (y as checkCollision is given it)
   * @param {number} radius - the player's collision radius
   * @param {Array} into - filled (cleared first) and returned
   * @returns {Array<Creature>}
   */
  static creaturesBlockingPlayer(position, radius, into) {
    return this.creaturesInTheWay(position, radius, null, null, into);
  }

  /**
   * The creatures that block a mover at `position` (same overlap, same
   * layer as checkCollision), in `area` (default: the active one). A
   * pushed creature pushes these on (core/CreaturePush chains).
   * @param {Object} position - the candidate position {x, y, z}
   * @param {number} radius - the mover's radius
   * @param {?string} ignoreId - the mover's own id (null: the player)
   * @param {?Area} area - the mover's area
   * @param {Array} into - filled (cleared first) and returned
   * @returns {Array<Creature>}
   */
  static creaturesInTheWay(position, radius, ignoreId, area, into) {
    into.length = 0;
    const { creatures } = blockersOf(area ? area.entities : gameState.entities);
    for (let i = 0; i < creatures.length; i += 1) {
      if (this.blocksOnLayer(creatures[i], position, radius, ignoreId, area, null)) {
        into.push(creatures[i]);
      }
    }
    return into;
  }

  /**
   * Is any creature of the player's/active area, on any layer, within
   * `reach` of `position` plus its own body (horizontally)? A cheap
   * reject for core/CreaturePush before it does any collision work.
   * @returns {boolean}
   */
  static anyCreatureNear(position, reach) {
    const { creatures } = blockersOf(gameState.entities);
    for (let i = 0; i < creatures.length; i += 1) {
      if (
        this.checkCircleCircleCollision(position, reach, creatures[i].position, creatures[i].size)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Does `entity` block the mover? Arguments as in checkCollision.
   * @returns {boolean}
   */
  static blocksOnLayer(entity, position, radius, ignoreId, area, fromPosition) {
    // Skip self, and anything the mover's body doesn't overlap
    if (entity.id === ignoreId) return false;
    if (!this.overlapsBlocker(entity, position, radius, ignoreId, fromPosition)) return false;

    // Skip entities at different elevations. Both tests are pure, so the
    // cheap overlap runs first and layers (a grid + ramp lookup each) are
    // derived only for an entity that actually overlaps: the same verdict.
    const positionElevation = this.getElevationForPosition(position, area);
    const entityElevation = this.getElevationForPosition(entity.position, area);
    if (Math.abs(positionElevation - entityElevation) > ELEVATION_COLLISION_THRESHOLD) return false;

    return true;
  }

  /**
   * Would `entity` block a mover of `radius` at `position` if they shared a
   * layer? (checkCollision applies the layer filter.) Arguments as in
   * checkCollision.
   * @returns {boolean}
   */
  static overlapsBlocker(entity, position, radius, ignoreId, fromPosition) {
    // Check collision based on entity type
    if (entity.type === 'wall') {
      return this.checkCircleBoxCollision(position, radius, entity.position, BOX_HALF_SIZE);
    }
    if (entity.type === 'gate' || entity.type === 'waystone-gate') {
      // A CREATURE never moves into a gate (the designer, 2026-11-28: "Let's
      // not allow creatures to wander into gates on their own either"):
      // closed or open, plain or door (either face, one-way included), or
      // the deployed waystone gate — by drift, push or chain alike. One
      // already in a gate's box may only come out (enteringGate).
      if (ignoreId !== null) return this.enteringGate(entity, position, radius, fromPosition);
      // The PLAYER walks into the waystone gate (it teleports them) and
      // collides only with closed gates (shutGateBlocks)
      if (entity.type === 'waystone-gate' || entity.isOpen) return false;
      return this.shutGateBlocks(entity, position, radius, fromPosition);
    }
    if (entity.type === 'creature') {
      // Creature-creature collision (circle-circle)
      const creatureRadius = entity.size || 0.9;
      return this.checkCircleCircleCollision(position, radius, entity.position, creatureRadius);
    }
    if (entity.type === 'fountain') {
      // Fountains are solid landmarks — circle-circle against the basin
      // (matches the radius-1.5 cylinder mesh in Fountain.createMesh). Movers
      // (creatures lured toward it, or the player) bump the rim rather than
      // passing through; they still activate it from within audible range.
      return this.checkCircleCircleCollision(
        position,
        radius,
        entity.position,
        FOUNTAIN_COLLISION_RADIUS
      );
    }
    return false;
  }

  /**
   * The PLAYER and a SHUT gate (plain or door). From outside it is solid.
   * A gate can also shut on a player already touching it, or in it: it
   * closes at the press of R when they take one of its keys (blind test 20:
   * R from the gate's edge, then a walk on THROUGH it with the key), and a
   * one-way crossing lands them inside their closed partner face. They can
   * always get out, and never through:
   *  - CENTRE OUTSIDE the box, body touching it: only out, never deeper
   *    (enteringGate, a creature's rule). Sliding along the face is allowed.
   *  - CENTRE INSIDE, the gate shut by a take (its keys are missing: the
   *    player may hold them): a door is left across its FACING side only,
   *    its own room's, the side the pole takes across from there (E27); a
   *    plain gate by the side of the half they stand in, never past its
   *    middle. (The pole is refused in a plain gate's cell, so no take shuts
   *    one round the player's centre; the rule stands so nothing else can.)
   *  - CENTRE INSIDE, shut for any other reason (a one-way arrival): out by
   *    any side (DESIGN.md: solid from outside, open from within).
   * @returns {boolean} true if the gate blocks this candidate
   */
  static shutGateBlocks(gate, position, radius, fromPosition) {
    if (!this.checkCircleBoxCollision(position, radius, gate.position, BOX_HALF_SIZE)) return false;
    if (
      !fromPosition ||
      !this.checkCircleBoxCollision(fromPosition, radius, gate.position, BOX_HALF_SIZE)
    ) {
      return true;
    }
    const inBox = ({ x, z }) =>
      Math.abs(x - gate.position.x) < BOX_HALF_SIZE &&
      Math.abs(z - gate.position.z) < BOX_HALF_SIZE;
    if (!inBox(fromPosition)) return this.enteringGate(gate, position, radius, fromPosition);
    const out = FACING_STEP[gate.facing];
    if (!gate.shutByTake || !out) return false;
    // How far along the way through (positive: the facing side)
    const along = (p) => (p.x - gate.position.x) * out[0] + (p.z - gate.position.z) * out[1];
    if (gate.link) return !inBox(position) && along(position) < BOX_HALF_SIZE;
    const side = along(fromPosition);
    return side !== 0 && side * along(position) <= 0;
  }

  /**
   * A creature and a gate (any: see overlapsBlocker), and the player's
   * edge against a shut one (shutGateBlocks): the gate is solid,
   * like a wall. One whose body already lies in the box (placed there, or
   * a waystone gate deployed on it) may come OUT, never go deeper: a
   * candidate overlapping the box is refused only if it overlaps it more
   * than the move's start did (gateDepth). Sliding at the same depth is
   * allowed. Without a start (a release spot), any overlap is refused.
   * @returns {boolean} true if the gate blocks this candidate
   */
  static enteringGate(gate, position, radius, fromPosition) {
    const depth = this.gateDepth(gate, position, radius);
    if (depth <= 0) return false;
    return !fromPosition || depth > this.gateDepth(gate, fromPosition, radius);
  }

  /**
   * How far a body of `radius` at `position` reaches into a gate's 3x3 box
   * (its radius less the centre's signed distance to the box: > 0 is
   * overlap, larger is deeper — the box's centre is the deepest).
   * @returns {number}
   */
  static gateDepth(gate, position, radius) {
    const ox = Math.abs(position.x - gate.position.x) - BOX_HALF_SIZE;
    const oz = Math.abs(position.z - gate.position.z) - BOX_HALF_SIZE;
    const outside = Math.hypot(Math.max(ox, 0), Math.max(oz, 0));
    const inside = Math.min(Math.max(ox, oz), 0);
    return radius - (outside + inside);
  }

  /**
   * Check collision between a circle and a box
   * @param {Object} circlePos - Circle position {x, y, z}
   * @param {number} circleRadius - Circle radius
   * @param {Object} boxPos - Box center position {x, y, z}
   * @param {number} boxHalfSize - Half the box size (box is 3x3, so halfSize = 1.5)
   * @returns {boolean} True if collision
   */
  static checkCircleBoxCollision(circlePos, circleRadius, boxPos, boxHalfSize) {
    // Find closest point on box to circle (in 2D x-z plane)
    const closestX = Math.max(
      boxPos.x - boxHalfSize,
      Math.min(circlePos.x, boxPos.x + boxHalfSize)
    );
    const closestZ = Math.max(
      boxPos.z - boxHalfSize,
      Math.min(circlePos.z, boxPos.z + boxHalfSize)
    );

    // Calculate distance from circle center to closest point
    const distanceX = circlePos.x - closestX;
    const distanceZ = circlePos.z - closestZ;
    const distanceSquared = distanceX * distanceX + distanceZ * distanceZ;

    // Collision if distance is less than circle radius
    return distanceSquared < circleRadius * circleRadius;
  }

  /**
   * Check collision between two circles
   * @param {Object} pos1 - First circle position {x, y, z}
   * @param {number} radius1 - First circle radius
   * @param {Object} pos2 - Second circle position {x, y, z}
   * @param {number} radius2 - Second circle radius
   * @returns {boolean} True if collision
   */
  static checkCircleCircleCollision(pos1, radius1, pos2, radius2) {
    const dx = pos1.x - pos2.x;
    const dz = pos1.z - pos2.z;
    const distanceSquared = dx * dx + dz * dz;
    const minDistance = radius1 + radius2;

    return distanceSquared < minDistance * minDistance;
  }
}

export default CollisionDetector;
