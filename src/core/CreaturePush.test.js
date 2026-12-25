/**
 * The player pushes creatures (the designer, 2026-11-28: "The player should
 * be able to push the creatures, but the creatures cannot be pushed into an
 * open gate."). Walking into a creature carries it along the motion under
 * its own collision rules; one that can't move blocks the player as before;
 * an open gate is a wall to it, as to every creature move.
 *
 * Fixture creature-push (world = grid x 3): the creature at (15, 15), a
 * wall north of it at (15, 6) (south face z = 7.5), and a wall line at
 * x = 22.5..25.5 east of it with the gate "doorway" in it (cell (24, 15):
 * box x 22.5..25.5, z 13.5..16.5) between walls (24, 12) and (24, 18).
 */
import CollisionDetector from 'core/CollisionDetector';
import Creature from 'entities/Creature';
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

  it('nor does its own drift carry it into an open gate: coming into its field it is hushed at the edge', async () => {
    creature.audibleRange = 5; // the gate hears it to 5 units: its field
    gate.open();
    creature.position.x = gate.position.x - 7;
    creature.velocity.x = creature.maxSpeed; // a shove east, as a dissonance gives
    for (let t = 0; t < 1500 && !creature.hushed; t += 16) {
      creature.velocity.x = creature.maxSpeed;
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      expect(inGateBox(creature)).toBe(false);
    }
    expect(creature.hushed).toBe(true);
    expect(gate.position.x - creature.position.x).toBeGreaterThanOrEqual(5);
    expect(gate.position.x - creature.position.x).toBeLessThan(5.3);
    // Silent and still from then on, whatever drives it
    const { x } = creature.position;
    creature.velocity.x = creature.maxSpeed;
    await ctx.tick(160);
    expect(creature.position.x).toBe(x);
    expect(ctx.isGateOpen(gate)).toBe(true);
  });

  it('one let out inside the field drifts to the open gate’s face and parks there', async () => {
    creature.position.x = -30; // out of its ear as it opens: no key of it
    gate.open();
    creature = new Creature({ x: 21, y: 0, z: 15 }, { ...creature.toSpec() });
    ctx.getEntityManager().add(creature);
    for (let t = 0; t < 500; t += 16) {
      creature.velocity.x = creature.maxSpeed;
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      expect(inGateBox(creature)).toBe(false);
    }
    expect(creature.hushed).toBe(false);
    expect(creature.position.x).toBeGreaterThan(GATE_WEST_FACE - creature.size - 0.15);
  });
});

/**
 * Chain pushes (the designer, 2026-11-28: "A creature being pushed by the
 * player should be able to push another creature."). Fixture
 * creature-chain: the same walls and gate as creature-push (wall south
 * face z = 7.5 north of x = 15; the "doorway" gate in the wall line at
 * x = 22.5), three creatures that never hear each other (range 1).
 */
describe('A pushed creature pushes the creatures in its way', () => {
  const TOUCH = 0.9 + 0.9; // two creature bodies
  let first;
  let second;
  let third;
  let doorway;

  beforeEach(() => {
    ctx.loadPuzzle('creature-chain');
    [first, second, third] = ctx.getCreatures();
    [doorway] = ctx.getGates();
  });

  const place = (c, x, z) => {
    c.position.x = x;
    c.position.z = z;
  };
  const gap = (a, b) => Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
  // A column north from (15, 15): first at the south end, the player behind it
  const column = (...creatures) => {
    creatures.forEach((c, i) => place(c, 15, 15 - i * (TOUCH + 0.05)));
    ctx.setPlayerPosition({ x: 15, z: 15 + CONTACT + 0.05 });
  };
  const playerGap = (c) => {
    const p = ctx.getPlayerPosition();
    return Math.hypot(p.x - c.position.x, p.z - c.position.z);
  };
  const noOverlaps = (creatures) => {
    for (let i = 0; i < creatures.length; i += 1) {
      expect(playerGap(creatures[i])).toBeGreaterThanOrEqual(CONTACT - 1e-6);
      for (let j = i + 1; j < creatures.length; j += 1) {
        expect(gap(creatures[i], creatures[j])).toBeGreaterThanOrEqual(TOUCH - 1e-6);
      }
    }
  };

  it('two in a line: the first pushes the second along, both at the walking pace', async () => {
    column(first, second);
    const startZ = second.position.z;
    await walk(['w'], 500, () => noOverlaps([first, second, third]));

    expect(second.position.z).toBeLessThan(startZ - 1.5);
    expect(second.position.x).toBeCloseTo(15, 5);
    expect(gap(first, second)).toBeLessThan(TOUCH + 0.1); // kept in touch
    expect(playerGap(first)).toBeLessThan(CONTACT + 0.1);
  });

  it('three in a line: down the whole chain', async () => {
    column(first, second, third);
    const startZ = third.position.z;
    await walk(['w'], 500, () => noOverlaps([first, second, third]));

    expect(third.position.z).toBeLessThan(startZ - 1.5);
    expect(gap(second, third)).toBeLessThan(TOUCH + 0.1);
    expect(gap(first, second)).toBeLessThan(TOUCH + 0.1);
  });

  it('a chain blocked by a wall stops whole, and the player behind it', async () => {
    column(first, second, third);
    await walk(['w'], 3000, () => {
      noOverlaps([first, second, third]);
      expect(third.position.z).toBeGreaterThanOrEqual(WALL_SOUTH_FACE + third.size - 1e-6);
    });

    // Stacked against the wall: front at its face, each behind the next
    expect(third.position.z).toBeLessThan(WALL_SOUTH_FACE + third.size + 0.2);
    expect(second.position.z).toBeLessThan(third.position.z + TOUCH + 0.2);
    expect(first.position.z).toBeLessThan(second.position.z + TOUCH + 0.2);
    expect(ctx.getPlayerPosition().z).toBeLessThan(first.position.z + CONTACT + 0.2);
  });

  it('a long step (a big frame) cannot carry a chain through a wall', () => {
    place(third, 15, WALL_SOUTH_FACE + 0.9 + 0.6);
    place(second, 15, third.position.z + TOUCH + 0.05);
    place(first, 15, second.position.z + TOUCH + 0.05);
    ctx.setPlayerPosition({ x: 15, z: first.position.z + CONTACT + 0.05 });
    ctx.holdKey('w');
    ctx.processMovement(3); // one 12-unit step: lands past the wall, unswept
    ctx.releaseKey('w');

    expect(third.position.z).toBeGreaterThanOrEqual(WALL_SOUTH_FACE + third.size - 1e-6);
    expect(third.position.z).toBeLessThan(WALL_SOUTH_FACE + third.size + 0.3); // was pushed
    noOverlaps([first, second, third]);
    expect(ctx.getPlayerPosition().z).toBeGreaterThan(first.position.z);
  });

  it('a chain never pushes its front creature into an open gate', async () => {
    doorway.open();
    // A row east toward the doorway (west face x = 22.5)
    place(second, 15, 15);
    place(first, 15 - TOUCH - 0.05, 15);
    ctx.setPlayerPosition({ x: first.position.x - CONTACT - 0.05, z: 15 });
    await walk(['d'], 3000, () => {
      expect(
        CollisionDetector.checkCircleBoxCollision(second.position, 0.9, doorway.position, 1.5)
      ).toBe(false);
      noOverlaps([first, second, third]);
    });

    expect(ctx.isGateOpen(doorway)).toBe(true);
    expect(second.position.x).toBeGreaterThan(GATE_WEST_FACE - second.size - 0.2); // got there
    expect(first.position.x).toBeLessThan(second.position.x - TOUCH + 1e-6);
  });

  it('pushed into a pair side by side, it pushes both', async () => {
    place(first, 15, 15);
    place(second, 15 - 0.95, 15 - 1.6); // ahead-left and ahead-right, apart
    place(third, 15 + 0.95, 15 - 1.6);
    ctx.setPlayerPosition({ x: 15, z: 15 + CONTACT + 0.05 });
    await walk(['w'], 500, () => noOverlaps([first, second, third]));

    expect(second.position.z).toBeLessThan(15 - 1.6 - 1.5);
    expect(third.position.z).toBeLessThan(15 - 1.6 - 1.5);
    // Straight along the motion: side by side as they were
    expect(second.position.x).toBeCloseTo(15 - 0.95, 5);
    expect(third.position.x).toBeCloseTo(15 + 0.95, 5);
    expect(second.position.z).toBeCloseTo(third.position.z, 5);
  });

  it('a creature the pole holds blocks the chain', async () => {
    column(first, second);
    second.held = true; // being drawn into the pole
    const holdZ = second.position.z;
    const firstZ = first.position.z;
    await walk(['w'], 500, () => noOverlaps([first, second, third]));

    expect(second.position.z).toBe(holdZ);
    expect(first.position.z).toBeGreaterThan(firstZ - 0.1); // it could not move
  });

  it('one drifting toward the chain on a song is pushed along all the same', async () => {
    column(first, second);
    const startZ = second.position.z;
    await walk(['w'], 500, () => {
      second.velocity.z = second.maxSpeed; // pulled toward the player, every frame
      noOverlaps([first, second, third]);
    });

    expect(second.position.z).toBeLessThan(startZ - 1.5);
    expect(gap(first, second)).toBeLessThan(TOUCH + 0.1); // parked against the one pushing it
  });
});
