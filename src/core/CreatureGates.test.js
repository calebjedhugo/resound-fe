/**
 * No creature ever moves into a gate (the designer, 2026-11-28: "Let's not
 * allow creatures to wander into gates on their own either."): closed or
 * open, plain or door (both faces of a linked door, a one-way door's
 * always-open face) and the deployed waystone gate — by a song's drift as
 * by a push. One already standing in a gate's cell (a level that starts it
 * there, a gate opening or a waystone gate deployed around it) may leave,
 * never go deeper.
 *
 * Fixture creature-doorway (world = grid x 3): "inside" at the centre of
 * the closed gate "doorway" (24, 15) in a wall line x = 22.5..25.5;
 * "lodger" at the centre of "hall" (6, 9), the always-open face of a
 * one-way door whose other face "vestibule" is at (6, 21).
 */
import gameState from 'core/GameState';
import CollisionDetector from 'core/CollisionDetector';
import PortalManager from 'core/PortalManager';
import WaystoneGatePad from 'entities/WaystoneGatePad';
import Creature from 'entities/Creature';

const BOX = 1.5;
// A drift stops up to one frame's step short of a face (discrete moves)

const inBox = (creature, centre) =>
  CollisionDetector.checkCircleBoxCollision(creature.position, creature.size, centre, BOX);

/** Drive a creature at full speed along (dx, dz) for ms, checking `each` every frame */
const drift = async (creature, dx, dz, ms, each = () => {}) => {
  for (let t = 0; t < ms; t += 16) {
    creature.velocity.x = dx * creature.maxSpeed;
    creature.velocity.z = dz * creature.maxSpeed;
    // eslint-disable-next-line no-await-in-loop
    await ctx.tick(16);
    each();
  }
  creature.velocity.x = 0;
  creature.velocity.z = 0;
};

describe('A creature standing in a gate leaves, never goes deeper', () => {
  let inside;
  let lodger;
  let doorway;
  let hall;

  beforeEach(() => {
    global.fetch = jest.fn(() => Promise.resolve({ ok: false, statusText: 'Not Found' }));
    ctx.loadPuzzle('creature-doorway');
    [inside, lodger] = ctx.getCreatures();
    [doorway, , hall] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a level that starts one in a CLOSED gate: it can drift out, and never back in', async () => {
    expect(ctx.isGateOpen(doorway)).toBe(false);
    expect(inBox(inside, doorway.position)).toBe(true);

    await drift(inside, -1, 0, 1000);
    expect(inBox(inside, doorway.position)).toBe(false); // out, west

    await drift(inside, 1, 0, 1000, () => expect(inBox(inside, doorway.position)).toBe(false));
    expect(inside.position.x).toBeGreaterThan(22.5 - inside.size - 0.15); // parked at the face
  });

  it('a gate opening around one: deeper is refused, out is allowed, then never back in', async () => {
    inside.position.x = 22.5; // half in from the west
    doorway.open();

    await drift(inside, 1, 0, 300); // toward the cell's middle
    expect(inside.position.x).toBeLessThanOrEqual(22.5);

    await drift(inside, -1, 0, 600);
    expect(inBox(inside, doorway.position)).toBe(false);

    await drift(inside, 1, 0, 1000, () => expect(inBox(inside, doorway.position)).toBe(false));
    expect(ctx.isGateOpen(doorway)).toBe(true);
  });

  it('nor can a push take one deeper into an open gate', async () => {
    inside.position.x = 22.5;
    doorway.open();
    ctx.setPlayerPosition({ x: 22.5 - 0.9 - 0.4 - 0.05, z: 15 });
    ctx.holdKey('d');
    await ctx.tick(500);
    ctx.releaseKey('d');
    expect(inside.position.x).toBeLessThanOrEqual(22.5);
  });

  it("a one-way door's always-open face: one starting in it leaves, and never returns", async () => {
    expect(ctx.isGateOpen(hall)).toBe(true);
    expect(inBox(lodger, hall.position)).toBe(true);

    await drift(lodger, 0, -1, 1000); // north, out of the cell
    expect(inBox(lodger, hall.position)).toBe(false);

    await drift(lodger, 0, 1, 1000, () => expect(inBox(lodger, hall.position)).toBe(false));
    expect(lodger.position.z).toBeGreaterThan(7.5 - lodger.size - 0.15); // parked at the face
  });
});

describe('A drifting creature stops at an open door, both faces', () => {
  let doorA;
  let doorB;

  beforeEach(() => {
    // Both faces live in the active area — there is no neighbour to fetch
    global.fetch = jest.fn(() => Promise.resolve({ ok: false, statusText: 'Not Found' }));
    ctx.loadPuzzle('portal-self'); // door-a at (15, 6), door-b at (15, 24)
    [doorA, doorB] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a creature drifting at either open face parks against it', async () => {
    doorA.open();
    doorB.open();
    ctx.setPlayerPosition({ x: 3, z: 15 }); // out of the way
    const north = ctx.addCreature({ position: { x: 15, y: 0, z: 10.5 }, audibleRange: 1 });
    const south = ctx.addCreature({ position: { x: 15, y: 0, z: 19.5 }, audibleRange: 1 });

    for (let t = 0; t < 1000; t += 16) {
      north.velocity.z = -north.maxSpeed; // at door-a, from the south
      south.velocity.z = south.maxSpeed; // at door-b, from the north
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      expect(inBox(north, doorA.position)).toBe(false);
      expect(inBox(south, doorB.position)).toBe(false);
    }
    expect(ctx.isGateOpen(doorA)).toBe(true);
    expect(ctx.isGateOpen(doorB)).toBe(true);
    expect(north.position.z).toBeLessThan(7.5 + north.size + 0.15);
    expect(south.position.z).toBeGreaterThan(22.5 - south.size - 0.15);
  });
});

describe('The deployed waystone gate', () => {
  let pad;

  beforeEach(() => {
    ctx.loadPuzzle('creature-push');
    pad = new WaystoneGatePad({ x: 15, y: 0, z: 27 });
    ctx.getEntityManager().add(pad);
  });

  it('a creature drifting at it parks against it; the player still walks in', async () => {
    const [creature] = ctx.getCreatures();
    creature.position.x = 10;
    creature.position.z = 27;
    ctx.setPlayerPosition({ x: 30, z: 30 });
    await drift(creature, 1, 0, 1000, () => expect(inBox(creature, pad.position)).toBe(false));
    expect(creature.position.x).toBeGreaterThan(13.5 - creature.size - 0.15);

    // The player is not stopped by it: walking in consumes it
    ctx.setPlayerPosition({ x: 15, z: 31 });
    ctx.holdKey('w');
    await ctx.tick(1000); // ~4 units north, onto its middle
    ctx.releaseKey('w');
    expect(ctx.getEntityManager().get(pad.id)).toBeFalsy();
    expect(gameState.activeWaystone || null).toBe(null);
  });

  it('deployed over a creature: it can drift out, and never back in', async () => {
    const [creature] = ctx.getCreatures();
    creature.position.x = 15;
    creature.position.z = 27;
    ctx.setPlayerPosition({ x: 30, z: 10 });
    await drift(creature, -1, 0, 1000);
    expect(inBox(creature, pad.position)).toBe(false);
    await drift(creature, 1, 0, 1000, () => expect(inBox(creature, pad.position)).toBe(false));
  });
});

describe("A song's push never carries a creature into an open gate", () => {
  // Real timers, as the consonance/dissonance tests run (entities/Creature.test)
  beforeEach(() => jest.useRealTimers());
  afterEach(() => {
    ctx.stopSinging();
    jest.useFakeTimers();
  });

  /** A minor 2nd from the player's side, again and again, drives it east at `gate` */
  const driveEast = async (creature, gate) => {
    const entityManager = ctx.getEntityManager();
    for (let t = 0; t < 1500; t += 16) {
      if (t % 400 === 0) ctx.startSinging([{ pitch: 'C#4', length: '1/1' }], 480);
      ctx.getMusicalClock().update(0.016);
      entityManager.update(0.016);
      expect(inBox(creature, gate.position)).toBe(false);
      // eslint-disable-next-line no-await-in-loop, no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  };

  it('a dissonance drives it as far as the open gate’s field, where it is hushed', async () => {
    ctx.loadPuzzle('creature-dissonance'); // creature at (30, 15), player at (15, 15)
    const [creature] = ctx.getCreatures();
    const gate = ctx.addGate({
      position: { x: 36, y: 0, z: 15 },
      song: [{ pitch: 'G5', length: '1/4' }],
    });
    gate.earRange = 4; // its field
    creature.position.x = 31.5;
    gate.open();
    await driveEast(creature, gate);

    expect(creature.hushed).toBe(true);
    expect(creature.position.x).toBeGreaterThan(31.5); // driven...
    expect(gate.position.x - creature.position.x).toBeGreaterThanOrEqual(4); // ...to the edge
    expect(gate.position.x - creature.position.x).toBeLessThan(4.3);
    expect(ctx.isGateOpen(gate)).toBe(true);
  }, 10000);

  it('one let out inside its field, no key of it, is stopped at its face', async () => {
    ctx.loadPuzzle('creature-dissonance');
    const [other] = ctx.getCreatures();
    const gate = ctx.addGate({
      position: { x: 36, y: 0, z: 15 }, // box x 34.5..37.5
      song: [{ pitch: 'G5', length: '1/4' }],
    });
    other.position.x = -30; // out of its ear as it opens
    gate.open();
    const creature = new Creature({ x: 32, y: 0, z: 15 }, other.toSpec());
    ctx.getEntityManager().add(creature);
    await driveEast(creature, gate);

    expect(creature.hushed).toBe(false);
    expect(creature.position.x).toBeGreaterThan(34.5 - creature.size - 0.15); // driven all the way
    expect(ctx.isGateOpen(gate)).toBe(true);
  }, 10000);
});
