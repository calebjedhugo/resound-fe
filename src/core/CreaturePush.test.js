/**
 * The player pushes creatures (the designer, 2026-11-28: "The player should
 * be able to push the creatures, but the creatures cannot be pushed into an
 * open gate."). Walking into a creature carries it along the motion under
 * its own collision rules; one that can't move blocks the player as before;
 * an open gate is a wall to a pushed creature (only to a pushed one).
 *
 * Fixture creature-push (world = grid x 3): the creature at (15, 15), a
 * wall north of it at (15, 6) (south face z = 7.5), and a wall line at
 * x = 22.5..25.5 east of it with the gate "doorway" in it (cell (24, 15):
 * box x 22.5..25.5, z 13.5..16.5) between walls (24, 12) and (24, 18).
 */
import CollisionDetector from 'core/CollisionDetector';
import { PLAYER_COLLISION_RADIUS } from 'core/constants';

const CONTACT = PLAYER_COLLISION_RADIUS + 0.9; // player body + creature body
const WALL_SOUTH_FACE = 7.5;
const GATE_WEST_FACE = 22.5;

let creature;
let gate;

beforeEach(() => {
  ctx.loadPuzzle('creature-push');
  [creature] = ctx.getCreatures();
  [gate] = ctx.getGates();
});

const inGateBox = (c) =>
  CollisionDetector.checkCircleBoxCollision(c.position, c.size, gate.position, 1.5);

/** Hold keys for ms, checking `each` after every frame */
const walk = async (keys, ms, each = () => {}) => {
  keys.forEach((k) => ctx.holdKey(k));
  for (let t = 0; t < ms; t += 16) {
    // eslint-disable-next-line no-await-in-loop
    await ctx.tick(16);
    each();
  }
  keys.forEach((k) => ctx.releaseKey(k));
};

describe('Walking into a creature pushes it', () => {
  it('carries the creature along the motion at the walking pace', async () => {
    ctx.setPlayerPosition({ x: 15, z: 15 + CONTACT + 0.05 });
    await walk(['w'], 500);

    // Walking north 0.5 s at 4 u/s: ~2 units, the creature ahead the whole way
    expect(creature.position.z).toBeLessThan(15 - 1.5);
    expect(creature.position.x).toBeCloseTo(15, 5); // straight along the motion
    const player = ctx.getPlayerPosition();
    expect(player.z - creature.position.z).toBeGreaterThanOrEqual(CONTACT);
    expect(player.z - creature.position.z).toBeLessThan(CONTACT + 0.1); // kept in touch
  });

  it('stops at a wall, and the player is blocked behind it', async () => {
    ctx.setPlayerPosition({ x: 15, z: 15 + CONTACT + 0.05 });
    await walk(['w'], 3000);

    // Against the wall's south face, never into it
    expect(creature.position.z).toBeGreaterThanOrEqual(WALL_SOUTH_FACE + creature.size - 1e-6);
    expect(creature.position.z).toBeLessThan(WALL_SOUTH_FACE + creature.size + 0.2);
    // The player stands behind the creature, not through it
    const player = ctx.getPlayerPosition();
    expect(player.z - creature.position.z).toBeGreaterThanOrEqual(CONTACT - 1e-6);
    expect(player.z).toBeLessThan(WALL_SOUTH_FACE + creature.size + CONTACT + 0.2);
  });

  it('a long step (a big frame) cannot carry the creature, or the player, through a wall', async () => {
    creature.position.z = WALL_SOUTH_FACE + creature.size + 0.6;
    ctx.setPlayerPosition({ x: 15, z: creature.position.z + CONTACT + 0.05 });
    ctx.holdKey('w');
    ctx.processMovement(2); // one 8-unit step: past the wall, unswept
    ctx.releaseKey('w');

    expect(creature.position.z).toBeGreaterThanOrEqual(WALL_SOUTH_FACE + creature.size - 1e-6);
    expect(creature.position.z).toBeLessThan(WALL_SOUTH_FACE + creature.size + 0.3); // was pushed
    expect(ctx.getPlayerPosition().z).toBeGreaterThan(creature.position.z); // still behind it
  });

  it('a push of its own (Creature.push) is stepped: never through a wall', () => {
    expect(creature.push(0, -20)).toBe(true);
    expect(creature.position.z).toBeGreaterThanOrEqual(WALL_SOUTH_FACE + creature.size - 1e-6);
    expect(creature.position.z).toBeLessThan(WALL_SOUTH_FACE + creature.size + 0.3);
  });
});

describe('A pushed creature never enters a gate', () => {
  it('an OPEN gate stops it like a wall', async () => {
    gate.open();
    ctx.setPlayerPosition({ x: 15 - CONTACT - 0.05, z: 15 });
    await walk(['d'], 3000, () => expect(inGateBox(creature)).toBe(false));

    expect(ctx.isGateOpen(gate)).toBe(true);
    expect(creature.position.x).toBeGreaterThan(GATE_WEST_FACE - creature.size - 0.2); // got there
    expect(ctx.getPlayerPosition().x).toBeLessThan(creature.position.x - CONTACT + 1e-6);
  });

  it('nor can it be squeezed in diagonally, sliding along the wall into the doorway', async () => {
    gate.open();
    // South-west of the doorway, pushed north-east: the wall line stops its
    // east motion and it slides north along the wall, past the gate's face
    creature.position.x = 20;
    creature.position.z = 19;
    ctx.setPlayerPosition({ x: 20 - 0.95, z: 19 + 0.95 }); // diagonal, just apart
    await walk(['w', 'd'], 1500, () => expect(inGateBox(creature)).toBe(false));

    expect(creature.position.x).toBeGreaterThan(GATE_WEST_FACE - creature.size - 0.2); // at the wall line
    expect(creature.position.x).toBeLessThanOrEqual(GATE_WEST_FACE - creature.size + 1e-6);
    expect(creature.position.z).toBeLessThan(16.5); // slid past the doorway's south edge
  });

  it('a CLOSED gate stops it too', async () => {
    expect(ctx.isGateOpen(gate)).toBe(false);
    ctx.setPlayerPosition({ x: 15 - CONTACT - 0.05, z: 15 });
    await walk(['d'], 3000, () => expect(inGateBox(creature)).toBe(false));

    expect(creature.position.x).toBeGreaterThan(GATE_WEST_FACE - creature.size - 0.2);
  });

  it('one already in an open doorway can be pushed out, never deeper', () => {
    gate.open();
    creature.position.x = GATE_WEST_FACE; // half in the box
    expect(creature.push(1, 0)).toBe(false); // deeper: refused
    expect(creature.position.x).toBe(GATE_WEST_FACE);
    expect(creature.push(-3, 0)).toBe(true); // out
    expect(inGateBox(creature)).toBe(false);
  });

  it('its own drift still carries it into an open gate (only the push changed)', async () => {
    gate.open();
    creature.position.x = 21;
    creature.velocity.x = creature.maxSpeed; // a shove east, as a dissonance gives
    await ctx.tick(500);
    expect(inGateBox(creature)).toBe(true);
  });
});
