/**
 * The pole (core/AbsorbManager; ruled 2026-11-23): R absorbs the nearest
 * creature in reach into the tape, Space releases the cursor slot's
 * creature ahead. One pole action at a time; a refusal is the grey slot
 * flash. A creature taken is silent from the moment the tip connects, a
 * creature released comes alive only once the pole is back — sounding as it
 * did, on its old beat — and neither duplicates nor vanishes when its area
 * is pruned and rebuilt from its puzzle (core/WorldMemory).
 */
import gameState from 'core/GameState';
import AbsorbManager, { POLE_TIMES } from 'core/AbsorbManager';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import { TAPE_SLOT_CAP, WORLD_SCALE } from 'core/constants';
import { HAND_SPARK_AT } from 'entities/PoleSparks';
import { onSlotFlash } from 'ui/slotFlash';
import { TEST_PUZZLES } from '../__tests__/helpers/testUtils';

const C4 = { pitch: 'C4', length: '1/4' };
const SPEC = { song: [C4], interval: 4, audibleRange: 10, size: 0.9, maxSpeed: 8 };

/** Face a heading (yaw 0 = -z, "north"; -PI/2 = +x, "east"). */
const face = (yaw) => {
  gameState.camera.viewCenter = [yaw, 0];
};

/** Collect the grey slot flashes. */
let flashes;
let stopListening;
beforeEach(() => {
  gameState.mode = 'PLAYING';
  face(0);
  flashes = [];
  stopListening = onSlotFlash((kind) => flashes.push(kind));
});
afterEach(() => {
  stopListening();
  AbsorbManager.setSlowmo(1);
  gameState.mode = 'MENU';
});

/** The onsets (beats) a creature sang, from the notes heard so far. */
const onsetsOf = (creature) =>
  ctx
    .getEmittedNotes()
    .filter((note) => note.source === creature.id)
    .map((note) => note.capturedAtBeat);

/** Time enough for the pole to reach and connect, not to finish. */
const untilConnected = () => ctx.tick((POLE_TIMES.extend + 0.05) * 1000);

describe('Absorbing a creature (R)', () => {
  it('takes the creature in reach into a slot of its own', async () => {
    ctx.loadPuzzle('recording-basic'); // a C4 creature 3 away (reach 5)
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(ctx.getInventorySlot(0)).toEqual(expect.objectContaining({ song: [C4], interval: 4 }));
    expect(ctx.getCreatures()).toHaveLength(0);
    expect(flashes).toEqual([]);
  });

  it('carrying some already, makes a new slot for it at the end', async () => {
    ctx.loadPuzzle('recording-basic');
    ctx.setInventorySlot(0, { ...SPEC, song: [{ pitch: 'G4', length: '1/4' }] });
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(gameState.player.inventory).toHaveLength(2);
    expect(ctx.getInventorySlot(0).song[0].pitch).toBe('G4'); // nothing overwritten
    expect(ctx.getInventorySlot(1).song[0].pitch).toBe('C4');
    expect(ctx.getActiveSlot()).toBe(1);
  });

  it('is refused (grey flash) when the strip is full', async () => {
    ctx.loadPuzzle('recording-basic');
    for (let i = 0; i < TAPE_SLOT_CAP; i += 1) ctx.setInventorySlot(i, SPEC);
    ctx.setActiveSlot(0);
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent']);
    expect(gameState.player.inventory).toHaveLength(TAPE_SLOT_CAP);
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it('is refused (grey flash) with no creature in reach', async () => {
    ctx.loadPuzzle('recording-out-of-range'); // a creature 9 away (reach 5)
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent']);
    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it('silences the creature the moment the tip connects: nothing more of its song is heard', async () => {
    ctx.loadPuzzle('recording-long-interval'); // sings C4 every 8 beats, beside the player
    await ctx.tick(16);
    const [creature] = ctx.getCreatures();

    ctx.pressKey('r');
    await untilConnected();
    ctx.clearEmittedNotes();
    expect(ctx.getCreatures()).toEqual([creature]); // still there, being drawn in
    await ctx.advanceBeats(12);

    expect(onsetsOf(creature)).toEqual([]);
    expect(ctx.getCreatures()).toHaveLength(0);
  });

  it('draws the body into the tip over the draw, the side nearest it first', async () => {
    ctx.loadPuzzle('recording-basic');
    await ctx.tick(16);
    const [creature] = ctx.getCreatures();

    ctx.pressKey('r');
    await untilConnected();
    const drawn = [];
    for (let i = 0; i < 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(60);
      drawn.push(creature.look.suck);
    }

    expect(drawn[0]).toBeGreaterThan(0);
    for (let i = 1; i < drawn.length; i += 1) expect(drawn[i]).toBeGreaterThanOrEqual(drawn[i - 1]);
    expect(drawn[drawn.length - 1]).toBeLessThan(1.0001);
  });

  it('answers one press at a time: R during an absorb is ignored', async () => {
    ctx.loadPuzzle('recording-chord'); // two creatures on one spot, both in reach
    await ctx.tick(16);

    ctx.pressKey('r');
    await ctx.tick(100);
    ctx.pressKey('r'); // the pole is still out
    ctx.pressKey('space');
    await ctx.finishPole();

    expect(gameState.player.inventory.filter(Boolean)).toHaveLength(1);
    expect(ctx.getCreatures()).toHaveLength(1);
  });
});

describe('The pole takes only a creature in front of the player, in sight', () => {
  /** A 10x10 room, the player at its middle (15, 15) facing north. */
  const enterRoom = ({ entities = [], floors = [] } = {}) => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'reach-room',
        name: 'Reach room',
        difficulty: 1,
        gridSize: 10,
        tempo: 120,
        playerStart: { x: 5, y: 0, z: 5 },
        floors,
        entities,
      })
    );
    face(0);
  };
  const creatureAt = (x, y, z, audibleRange = 15) => ({
    type: 'creature',
    position: { x, y, z },
    data: { song: [C4], interval: 4, audibleRange },
  });
  const C4_GATE = { type: 'gate', position: { x: 5, y: 0, z: 4 }, song: [C4] };

  /** What the reach mark, the hint and R each make of the moment. */
  const pressR = async () => {
    await ctx.tick(16);
    const promised = { count: ctx.getCreaturesInRange().length, target: AbsorbManager.target() };
    ctx.pressKey('r');
    await ctx.finishPole();
    return { promised, taken: ctx.getInventorySlot(0) };
  };

  it('takes a creature it faces, and refuses one behind (grey flash)', async () => {
    ctx.loadPuzzle('recording-basic'); // C4, 3 north
    face(Math.PI); // facing south: it is behind
    const behind = await pressR();
    expect(behind.taken).toBeNull();
    expect(flashes).toEqual(['silent']);

    face(0);
    const ahead = await pressR();
    expect(ahead.taken).toEqual(expect.objectContaining({ song: [C4] }));
  });

  it("reaches 40° either side of the heading, to the body's edge", async () => {
    // 3 away, the body (radius 0.9) spans 17.5° either side of its centre
    ctx.loadPuzzle('recording-basic');
    const spread = (Math.asin(0.9 / 3) * 180) / Math.PI;
    const degrees = (d) => (d * Math.PI) / 180;

    face(degrees(40 + spread + 3)); // its nearest edge 43° off
    expect((await pressR()).taken).toBeNull();
    face(-degrees(40 + spread + 3)); // ...the other way
    expect((await pressR()).taken).toBeNull();

    face(degrees(40 + spread - 3)); // 37° off
    expect((await pressR()).taken).not.toBeNull();
  });

  it('turning the view with the mouse turns the reach (the effective heading)', async () => {
    ctx.loadPuzzle('recording-basic'); // C4, 3 north
    const { mouse } = gameState.input;
    const was = { ...mouse };
    // The mouse far to the left of the screen's centre turns the view a
    // quarter turn left
    Object.assign(mouse, { screenCenter: [500, 400], position: [0, 400], centered: true });
    try {
      face(0); // north, turned to the west: it is off to the right
      await ctx.tick(16);
      expect(ctx.getCreaturesInRange()).toHaveLength(0);

      face(-Math.PI / 2); // east, turned to the north: dead ahead
      expect((await pressR()).taken).not.toBeNull();
    } finally {
      Object.assign(mouse, was);
    }
  });

  it('prefers the creature it faces over a nearer one off to the side', async () => {
    enterRoom({ entities: [creatureAt(5, 0, 4)] }); // 3 north, dead ahead
    const side = ctx.addCreature({ position: { x: 16.8, y: 0, z: 13 } }); // 2.7 away, 42° off
    side.song = [{ pitch: 'G4', length: '1/4' }];

    const { promised, taken } = await pressR();

    expect(promised.count).toBe(2);
    expect(taken.song[0].pitch).toBe('C4');
    expect(ctx.getCreatures()).toEqual([side]);
  });

  it('a wall between them blocks it — the reach mark, the hint and R alike', async () => {
    enterRoom({
      entities: [{ type: 'wall', position: { x: 5, y: 0, z: 4 } }, creatureAt(5, 0, 3)],
    });
    const blocked = await pressR();
    expect(blocked.promised).toEqual({ count: 0, target: null });
    expect(blocked.taken).toBeNull();
    expect(flashes).toEqual(['silent']);

    enterRoom({ entities: [creatureAt(5, 0, 3)] }); // no wall: 6 away, in reach
    expect((await pressR()).taken).not.toBeNull();
  });

  it('a gate between them blocks it, closed or open — the reach mark, the hint and R alike', async () => {
    enterRoom({ entities: [C4_GATE, creatureAt(5, 0, 3)] });
    const closed = await pressR();
    expect(closed.promised).toEqual({ count: 0, target: null });
    expect(closed.taken).toBeNull();

    ctx.getGates()[0].open(); // an empty doorway: seen through, never reached through
    const open = await pressR();
    expect(open.promised).toEqual({ count: 0, target: null });
    expect(open.taken).toBeNull();
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it("a raised floor blocks it: a creature on top can't be reached from beneath", async () => {
    const floors = [{ elevation: 1, x1: 2, z1: 1, x2: 8, z2: 4 }];
    enterRoom({ floors, entities: [creatureAt(5, 1, 3)] });
    expect((await pressR()).taken).toBeNull();

    // Up on the floor with it, the same distance away
    enterRoom({ floors, entities: [creatureAt(5, 1, 2)] });
    ctx.setPlayerPosition({ x: 15, z: 12 });
    expect((await pressR()).taken).not.toBeNull();
  });

  it('the reach mark and the hint promise exactly what R does, all the way round', async () => {
    const outcomes = [];
    for (let step = 0; step < 24; step += 1) {
      const walled = step % 2 === 1;
      enterRoom({
        entities: [
          ...(walled ? [{ type: 'wall', position: { x: 6, y: 0, z: 4 } }] : []),
          creatureAt(5, 0, 4),
          creatureAt(6, 0, 3),
        ],
      });
      ctx.emptyInventory();
      face((step * Math.PI * 2) / 24);
      // eslint-disable-next-line no-await-in-loop
      const { promised, taken } = await pressR();
      expect(Boolean(taken)).toBe(promised.count > 0);
      expect(Boolean(taken)).toBe(promised.target !== null);
      if (taken) expect(taken.song).toEqual(promised.target.song);
      outcomes.push(Boolean(taken));
    }
    // Both answers came up
    expect(outcomes).toContain(true);
    expect(outcomes).toContain(false);
  });
});

describe('The pole never goes through a gate, nor is used from inside one', () => {
  // The pole's look (main.js builds it; most tests run without one)
  beforeAll(() => AbsorbManager.initialize());
  afterAll(() => {
    AbsorbManager.pole = null;
  });

  /** A 10x10 room, the player at its middle (15, 15) facing north. */
  const enterRoom = (entities) => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'gate-room',
        name: 'Gate room',
        difficulty: 1,
        gridSize: 10,
        tempo: 120,
        playerStart: { x: 5, y: 0, z: 5 },
        entities,
      })
    );
    face(0);
  };
  const creatureAt = (x, z) => ({
    type: 'creature',
    position: { x, y: 0, z },
    data: { song: [C4], interval: 4, audibleRange: 15 }, // reach 7.5
  });
  const gateAt = (x, z) => ({ type: 'gate', position: { x, y: 0, z }, song: [C4] });

  // Every refusal's detail (the grey flash says why)
  let details;
  let stop;
  beforeEach(() => {
    details = [];
    stop = onSlotFlash((kind, detail) => details.push(detail));
  });
  afterEach(() => stop());

  /** Run the pole to its end, noting each frame whether the rod showed. */
  const watchPole = async () => {
    const frames = [];
    for (let i = 0; i < 60; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
      frames.push({
        kind: AbsorbManager.kind,
        rod: AbsorbManager.pole.visible,
        reach: AbsorbManager.reachingFor && { ...AbsorbManager.reachingFor },
        sparks: AbsorbManager.pole.sparks.kind,
      });
    }
    return frames;
  };

  it('R at a creature behind an open gate: the rod bounces off the gate, sparks fly there, nothing is taken', async () => {
    // The gate's cell spans z 10.5..13.5; its face toward the player is z 13.5
    enterRoom([gateAt(5, 4), creatureAt(5, 3)]);
    ctx.getGates()[0].open();
    await ctx.tick(16);
    const sparksBefore = AbsorbManager.pole.sparks.bursts;

    ctx.pressKey('r');
    const frames = await watchPole();

    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(ctx.getCreatures()).toHaveLength(1);
    expect(details).toEqual([{ poleRefused: 'gate' }]);
    // The rod went out to the gate's face and no further, and came back
    const out = frames.filter((f) => f.kind === 'bounce');
    expect(out.length).toBeGreaterThan(0);
    expect(out.some((f) => f.rod)).toBe(true);
    for (const { reach } of out) {
      expect(reach.z).toBeGreaterThan(13.5);
      expect(reach.z).toBeLessThan(13.6);
      expect(reach.x).toBeCloseTo(15);
    }
    expect(frames[frames.length - 1]).toEqual(
      expect.objectContaining({ kind: null, rod: false, sparks: null })
    );
    // Sparks flew off the face, once
    expect(AbsorbManager.pole.sparks.bursts).toBe(sparksBefore + 1);
    expect(frames.some((f) => f.sparks === 'gate')).toBe(true);
    expect(AbsorbManager.pole.sparks.origin.z).toBeCloseTo(out[0].reach.z);
  });

  it('a closed gate in the way bounces it the same', async () => {
    enterRoom([gateAt(5, 4), creatureAt(5, 3)]);
    await ctx.tick(16);

    ctx.pressKey('r');
    const frames = await watchPole();

    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(details).toEqual([{ poleRefused: 'gate' }]);
    expect(frames.some((f) => f.kind === 'bounce' && f.rod)).toBe(true);
    expect(frames.some((f) => f.sparks === 'gate')).toBe(true);
  });

  it('nothing in reach and no gate in the way: only the grey flash, no rod, no sparks', async () => {
    enterRoom([creatureAt(5, 0)]); // 15 away: out of reach
    await ctx.tick(16);
    const sparksBefore = AbsorbManager.pole.sparks.bursts;

    ctx.pressKey('r');
    const frames = await watchPole();

    expect(details).toEqual([null]);
    expect(frames.every((f) => !f.rod && f.kind === null)).toBe(true);
    expect(AbsorbManager.pole.sparks.bursts).toBe(sparksBefore);
  });

  it('Space into an open gate: the rod bounces off it, and the release marker flares', async () => {
    enterRoom([gateAt(5, 4)]); // the spot 2.5 ahead lies in the gate's cell
    ctx.getGates()[0].open();
    ctx.setInventorySlot(0, SPEC);
    await ctx.tick(16);

    ctx.pressKey('space');
    const frames = await watchPole();

    expect(ctx.getCreatures()).toHaveLength(0);
    expect(ctx.getInventorySlot(0)).toEqual(expect.objectContaining({ song: [C4] }));
    expect(details).toEqual([{ releaseRefused: true, poleRefused: 'gate' }]);
    expect(frames.some((f) => f.kind === 'bounce' && f.rod)).toBe(true);
    expect(frames.some((f) => f.sparks === 'gate')).toBe(true);
  });

  describe('standing in a gate', () => {
    // The player's cell (5, 5) is an open gate; a creature 6 ahead, in reach
    const standInGate = async () => {
      enterRoom([gateAt(5, 5), creatureAt(5, 3)]);
      ctx.getGates()[0].open();
      await ctx.tick(16);
    };

    it('R does nothing but throw sparks from the hand: no rod, nothing taken, nothing in reach', async () => {
      await standInGate();
      expect(ctx.getCreaturesInRange()).toHaveLength(0);
      expect(AbsorbManager.target()).toBeNull();

      ctx.pressKey('r');
      const frames = await watchPole();

      expect(ctx.getInventorySlot(0)).toBeNull();
      expect(ctx.getCreatures()).toHaveLength(1);
      expect(details).toEqual([{ poleRefused: 'in-gate' }]);
      expect(frames.every((f) => !f.rod && f.kind === null)).toBe(true);
      expect(frames[0].sparks).toBe('hand');
      expect(AbsorbManager.pole.sparks.origin).toEqual(HAND_SPARK_AT);
    });

    it('Space does the same, the creature kept in its slot', async () => {
      await standInGate();
      ctx.setInventorySlot(0, SPEC);

      ctx.pressKey('space');
      const frames = await watchPole();

      expect(ctx.getCreatures()).toHaveLength(1); // only the room's own
      expect(ctx.getInventorySlot(0)).toEqual(expect.objectContaining({ song: [C4] }));
      expect(details).toEqual([{ releaseRefused: true, poleRefused: 'in-gate' }]);
      expect(frames.every((f) => !f.rod && f.kind === null)).toBe(true);
      expect(frames[0].sparks).toBe('hand');
    });

    it('stepped out of it, R takes the creature again', async () => {
      await standInGate();
      ctx.setPlayerPosition({ x: 15, z: 18 }); // a cell south, out of the gate
      ctx.addCreature({ position: { x: 15, y: 0, z: 21 } }); // 3 further south
      face(Math.PI); // facing it, the gate behind
      await ctx.tick(16);

      ctx.pressKey('r');
      await ctx.finishPole();

      expect(details).toEqual([]);
      expect(ctx.getInventorySlot(0)).not.toBeNull();
    });
  });

  describe('a door (a linked gate)', () => {
    const portalB = {
      id: 'portal-b',
      name: 'Portal B',
      difficulty: 1,
      gridSize: 10,
      tempo: 120,
      playerStart: { x: 1, y: 0, z: 1 },
      entities: [
        {
          type: 'gate',
          id: 'south-door',
          facing: 'south',
          link: { puzzleId: 'portal-a', gateId: 'north-door' },
          position: { x: 5, y: 0, z: 7 },
          song: [C4],
        },
      ],
    };
    beforeEach(() => {
      global.fetch = jest.fn((url) =>
        Promise.resolve(
          url === '/puzzles/portal-b.json'
            ? { ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(portalB))) }
            : { ok: false, statusText: 'Not Found' }
        )
      );
      ctx.loadPuzzle('portal-a'); // its door at cell (5, 2): z 4.5..7.5
      face(0);
    });
    afterEach(() => {
      PortalManager.reset();
      delete global.fetch;
    });

    it('open, R aimed at it bounces off its face (what shows through is another place)', async () => {
      ctx.getGates()[0].open();
      ctx.setPlayerPosition({ x: 15, z: 10.5 }); // 3 short of its face
      await ctx.tick(16);

      ctx.pressKey('r');
      const frames = await watchPole();

      expect(details).toEqual([{ poleRefused: 'gate' }]);
      const out = frames.filter((f) => f.kind === 'bounce');
      expect(out.length).toBeGreaterThan(0);
      expect(out[0].reach.z).toBeGreaterThan(7.5);
      expect(out[0].reach.z).toBeLessThan(7.6);
      expect(frames.some((f) => f.sparks === 'gate')).toBe(true);
    });

    it('walked through, the player stands in its partner: R only sparks', async () => {
      ctx.getGates()[0].open();
      ctx.setPlayerPosition({ x: 15, z: 7 }); // into the door's cell: the crossing
      PortalManager.update();
      await jest.runAllTimersAsync();
      expect(gameState.currentPuzzle.id).toBe('portal-b');
      ctx.addCreature({ position: { x: 15, y: 0, z: 18 } }); // 4 ahead, in portal-b
      await ctx.tick(16);

      ctx.pressKey('r');
      const frames = await watchPole();

      expect(ctx.getInventorySlot(0)).toBeNull();
      expect(details).toEqual([{ poleRefused: 'in-gate' }]);
      expect(frames.every((f) => !f.rod)).toBe(true);
      expect(frames[0].sparks).toBe('hand');
    });

    // The door the player arrives in. Its facing (south) is its own room's side:
    // from its cell the pole takes across that side, so an arrival whose way out is filled by
    // creatures can always be cleared; Space is still refused there
    const arriveInB = async () => {
      ctx.getGates()[0].open();
      ctx.setPlayerPosition({ x: 15, z: 7 });
      PortalManager.update();
      await jest.runAllTimersAsync();
      expect(gameState.currentPuzzle.id).toBe('portal-b');
      face(Math.PI); // toward the door's own room (+z)
    };

    it("arrived in its partner, R takes a creature across the door's facing side", async () => {
      await arriveInB();
      ctx.addCreature({ position: { x: 15, y: 0, z: 25.5 } }); // 4.5 ahead, in portal-b's room
      await ctx.tick(100);
      expect(ctx.getCreaturesInRange()).toHaveLength(1);

      ctx.pressKey('r');
      await ctx.finishPole();

      expect(details).toEqual([]);
      expect(ctx.getInventorySlot(0)).not.toBeNull();
    });

    it('arrived in its partner, a FULL strip still takes the body in the way (never a soft-lock)', async () => {
      await arriveInB();
      for (let i = 0; i < TAPE_SLOT_CAP; i += 1) ctx.setInventorySlot(i, SPEC);
      ctx.addCreature({ position: { x: 15, y: 0, z: 25.5 } });
      await ctx.tick(100);

      ctx.pressKey('r');
      await ctx.finishPole();

      expect(details).toEqual([]);
      expect(gameState.player.inventory).toHaveLength(TAPE_SLOT_CAP + 1);
      expect(ctx.getInventorySlot(TAPE_SLOT_CAP)).not.toBeNull();
    });

    it('arrived in its partner, Space is still refused (sparks from the hand)', async () => {
      await arriveInB();
      ctx.setInventorySlot(0, SPEC);
      await ctx.tick(16);

      ctx.pressKey('space');
      const frames = await watchPole();

      expect(ctx.getInventorySlot(0)).toEqual(expect.objectContaining({ song: [C4] }));
      expect(details).toEqual([{ releaseRefused: true, poleRefused: 'in-gate' }]);
      expect(frames[0].sparks).toBe('hand');
    });
  });
});

describe('Releasing a creature (Space)', () => {
  it("lets the cursor slot's creature out 2.5 ahead, on the floor, and empties the slot", async () => {
    ctx.loadPuzzle('playback-basic'); // an empty room, the player at (15, 15)
    ctx.setInventorySlot(0, SPEC);
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();

    const [creature] = ctx.getCreatures();
    expect(creature.position.x).toBeCloseTo(15);
    expect(creature.position.z).toBeCloseTo(12.5);
    expect(creature.position.y).toBeCloseTo(0);
    expect(ctx.getInventorySlot(0)).toBeNull();
    expect(flashes).toEqual([]);
  });

  it('is refused (grey flash) with an empty cursor slot', async () => {
    ctx.loadPuzzle('playback-basic');
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent']);
    expect(ctx.getCreatures()).toHaveLength(0);
  });

  it.each([
    ['off the grid', { x: 15, z: 1.5 }, 0],
    ['where its body would hang over a cliff edge', { x: 15, z: 22.6 }, Math.PI, 'elevation-basic'],
    ['over the edge of a raised floor entirely', { x: 15, z: 24 }, Math.PI, 'elevation-basic'],
    ['onto a ramp', { x: 21, z: 30.5 }, 0, 'elevation-basic'],
  ])('is refused (grey flash) %s', async (_, where, yaw, puzzle = 'playback-basic') => {
    ctx.loadPuzzle(puzzle);
    ctx.setPlayerPosition(where);
    face(yaw);
    ctx.setInventorySlot(0, SPEC);
    const before = ctx.getCreatures().length;
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent']);
    expect(ctx.getCreatures()).toHaveLength(before);
    expect(ctx.getInventorySlot(0)).not.toBeNull();
  });

  it('is refused (grey flash) into a wall, or a gate', async () => {
    ctx.loadPuzzle('listening-gate-basic'); // a gate 3 north of the player
    ctx.setInventorySlot(0, SPEC);
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();
    ctx.setPlayerPosition({ x: 25.5, z: 15 }); // facing east, the perimeter wall ahead
    face(-Math.PI / 2);
    ctx.pressKey('space');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent', 'silent']);
    expect(ctx.getCreatures()).toHaveLength(0);
  });

  it("is refused (grey flash) past a wall's corner, where the player can't see it land", async () => {
    // Two walls meeting corner to corner: the spot ahead lies beyond them
    const squeeze = (walls) =>
      PortalManager.enterWorld(
        PuzzleLoader.validate({
          id: 'corner-room',
          name: 'Corner room',
          difficulty: 1,
          gridSize: 10,
          tempo: 120,
          playerStart: { x: 5, y: 0, z: 5 },
          entities: walls
            ? [5, 6].map((x) => ({ type: 'wall', position: { x, y: 0, z: x - 1 } }))
            : [],
        })
      );
    const releaseNorthEast = async () => {
      ctx.setPlayerPosition({ x: 15.3, z: 14.7 });
      face(-Math.PI / 4); // north-east, straight at the corner the walls share
      ctx.setInventorySlot(0, { ...SPEC, size: 0.3 });
      await ctx.tick(16);
      ctx.pressKey('space');
      await ctx.finishPole();
    };

    squeeze(true);
    await releaseNorthEast();
    expect(flashes).toEqual(['silent']);
    expect(ctx.getCreatures()).toHaveLength(0);

    squeeze(false);
    await releaseNorthEast();
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it('is refused (grey flash) where another creature is in the way', async () => {
    ctx.loadPuzzle('playback-basic');
    ctx.addCreature({ position: { x: 15, y: 0, z: 12 } });
    ctx.setInventorySlot(0, SPEC);
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();

    expect(flashes).toEqual(['silent']);
    expect(ctx.getCreatures()).toHaveLength(1);
  });

  it('stays still and out of reach until the pole is back; it sings, and a gate nearby hears it', async () => {
    ctx.loadPuzzle('listening-gate-basic'); // the gate wants C4 1/4, 3 north
    ctx.setInventorySlot(0, SPEC);
    face(-Math.PI / 2); // east: open floor
    await ctx.tick(16);
    const [gate] = ctx.getGates();

    ctx.pressKey('space');
    await ctx.tick(16);
    const [creature] = ctx.getCreatures();
    const at = { ...creature.position };
    await ctx.tick(100); // the pole still out
    expect(creature.held).toBe(true);
    expect(ctx.getCreaturesInRange()).toEqual([]);
    expect(creature.position).toEqual(at);

    await ctx.finishPole();
    expect(creature.held).toBe(false);
    await ctx.advanceBeats(6);

    expect(onsetsOf(creature).length).toBeGreaterThan(0);
    // It opened the gate (a song every 4 beats isn't a loop: it closes
    // between them — entities/GateLoop.test)
    expect(gate.openings).toBeGreaterThan(0);
  });

  it('answers one press at a time: Space during a release is ignored', async () => {
    ctx.loadPuzzle('playback-basic');
    ctx.setInventorySlot(0, SPEC);
    ctx.setInventorySlot(1, SPEC);
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.tick(100);
    ctx.pressKey('space');
    await ctx.finishPole();

    expect(ctx.getCreatures()).toHaveLength(1);
    expect(gameState.player.inventory).toHaveLength(1);
  });

  it('its slot goes with it, and the cursor rests on the next creature carried', async () => {
    ctx.loadPuzzle('playback-basic');
    ['C4', 'E4', 'G4'].forEach((pitch, i) =>
      ctx.setInventorySlot(i, { ...SPEC, song: [{ pitch, length: '1/4' }] })
    );
    ctx.setActiveSlot(1);
    await ctx.tick(16);

    ctx.pressKey('space');
    await ctx.finishPole();

    const carried = gameState.player.inventory.map(({ spec }) => spec.song[0].pitch);
    expect(carried).toEqual(['C4', 'G4']);
    expect(ctx.getActiveSlot()).toBe(1);
  });
});

describe('A creature taken and let out again is the same creature', () => {
  it('sounds the same: its voice (the timbre its instrument rolled) comes with it', async () => {
    ctx.loadPuzzle('recording-basic');
    await ctx.tick(16);
    const [before] = ctx.getCreatures();
    const was = before.instrument.getVoice();
    expect(was.warmth).toEqual(expect.any(Number));

    ctx.pressKey('r');
    await ctx.finishPole();
    ctx.pressKey('space');
    await ctx.finishPole();

    const [after] = ctx.getCreatures();
    expect(after).not.toBe(before);
    expect(after.instrument.getVoice()).toEqual(was);
    expect(after.song).toEqual(before.song);
    expect(after.audibleRange).toBe(before.audibleRange);
  });
});

describe('A released creature sings its first note on the beat it is let out', () => {
  /** Run the clock on to `beat` (from below it). */
  const untilBeat = (beat) => ctx.advanceBeats(beat - ctx.getCurrentBeat());

  /** Release the cursor slot's creature (east, open floor) and wait for its first note. */
  const releaseAndListen = async () => {
    const pressedAt = ctx.getCurrentBeat();
    ctx.pressKey('space');
    const [creature] = ctx.getCreatures();
    for (let i = 0; i < 100 && onsetsOf(creature).length === 0; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(8);
    }
    return { pressedAt, creature, firstAt: onsetsOf(creature)[0] };
  };

  beforeEach(async () => {
    ctx.loadPuzzle('playback-basic'); // an empty room, 120 bpm
    ctx.setInventorySlot(0, SPEC); // C4 every 4 beats
    face(-Math.PI / 2);
    await ctx.tick(16);
  });

  it('pressed mid-beat, on the next beat', async () => {
    await untilBeat(5.5);
    const { firstAt } = await releaseAndListen();

    expect(firstAt).toBeGreaterThanOrEqual(6);
    expect(firstAt).toBeLessThan(6.05);
  });

  it('pressed just past a beat (the late grace), on that beat: at once', async () => {
    await untilBeat(5.04);
    const { pressedAt, firstAt } = await releaseAndListen();

    expect(pressedAt % 1).toBeLessThan(0.1);
    expect(firstAt).toBeLessThan(5.1);
  });

  it('its schedule starts again from that beat, whatever beat it sang on before', async () => {
    // Absorbed singing on beats 0, 4, 8...; let out on beat 10
    ctx.emptyInventory();
    ctx.loadPuzzle('recording-basic');
    face(0); // facing it
    await ctx.tick(16);
    ctx.pressKey('r');
    await ctx.finishPole();
    expect(ctx.getInventorySlot(0)).not.toBeNull();
    face(Math.PI / 2); // west: open floor
    await untilBeat(9.5);
    const { creature } = await releaseAndListen();
    await ctx.advanceBeats(9);

    const onsets = onsetsOf(creature);
    expect(onsets.length).toBe(3);
    onsets.forEach((beat, n) => {
      expect(beat).toBeGreaterThanOrEqual(10 + 4 * n);
      expect(beat).toBeLessThan(10 + 4 * n + 0.05);
    });
  });

  it('a song begun in the late grace is drawn back onto the grid whole', async () => {
    // (The harness runs an instrument's timers all at once, so what it is
    // told to play is checked here: the resound-sound instrument plays each
    // note at its place in the song plus its offset — the first, overdue,
    // at once for what is left of it — and ends the song on the grid)
    const run = [
      { pitch: 'C4', length: '1/4' },
      { pitch: 'D4', length: '1/4' },
      [
        { pitch: 'E4', length: '1/4' },
        { pitch: 'G4', length: '1/4' },
      ],
    ];
    ctx.setInventorySlot(0, { ...SPEC, song: run, interval: 8 });
    await untilBeat(5.06);
    const played = [];
    ctx.pressKey('space');
    const [creature] = ctx.getCreatures();
    const late = ctx.getCurrentBeat() - 5;
    jest.spyOn(creature.instrument, 'play').mockImplementation(({ data }) => {
      played.push(data);
      return Promise.resolve();
    });
    await ctx.tick(16);

    // It sings on the frame after the press: as late as the clock is then
    const offsetOf = (element) => (Array.isArray(element) ? element[0] : element).offset || 0;
    const ms = (beats) => gameState.musicalClock.beatsToMs(beats);
    expect(played).toHaveLength(1);
    const back = offsetOf(played[0][0]); // every note drawn back onto the grid
    expect(back).toBeLessThanOrEqual(-ms(late) + 1e-6);
    expect(back).toBeGreaterThan(-ms(late + 0.05));
    expect(offsetOf(played[0][1])).toBe(back);
    played[0][2].forEach((note) => expect(note.offset).toBe(back));
    expect(late).toBeGreaterThan(0.01);
    expect(creature.song[1].offset).toBeUndefined(); // its song itself untouched
  });

  it('with time before the beat, it has poured all the way out of the pole by then', async () => {
    await untilBeat(5.15);
    const { creature } = await releaseAndListen();

    expect(creature.look.suck).toBe(0);
  });

  it('with the beat close, it starts singing while it still pours out', async () => {
    await untilBeat(5.8);
    const { creature, firstAt } = await releaseAndListen();

    expect(firstAt).toBeLessThan(6.05);
    expect(creature.held).toBe(true);
    expect(creature.look.suck).toBeGreaterThan(0);
    await ctx.finishPole();
    expect(creature.look.suck).toBe(0);
  });
});

describe('No creature duplicated or lost when an area is pruned and rebuilt', () => {
  // Two rooms with no door between them: a jump (the waystone gate's
  // teleport) from one prunes the other, and a jump back rebuilds it from
  // its puzzle file
  const ROOM_A = { ...TEST_PUZZLES['recording-basic'], id: 'pole-room-a' };
  const ROOM_B = { ...TEST_PUZZLES['playback-basic'], id: 'pole-room-b' };
  const MIDDLE = { x: 5 * WORLD_SCALE, y: 0, z: 5 * WORLD_SCALE };

  beforeEach(() => {
    global.fetch = jest.fn((url) => {
      const data = [ROOM_A, ROOM_B].find((room) => url.endsWith(`/${room.id}.json`));
      return Promise.resolve({
        ok: !!data,
        statusText: data ? 'OK' : 'Not Found',
        json: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      });
    });
    PuzzleLoader.clearCache();
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));
  });

  afterEach(() => {
    delete global.fetch;
  });

  const jumpTo = async (puzzleId) => {
    await PortalManager.teleportToWaystone({ puzzleId, position: MIDDLE });
    face(0);
    await ctx.tick(16);
  };

  it('a creature absorbed from a puzzle does not come back when its area is rebuilt', async () => {
    await ctx.tick(16);
    ctx.pressKey('r');
    await ctx.finishPole();

    await jumpTo('pole-room-b');
    expect(PortalManager.getArea('pole-room-a')).toBeFalsy(); // pruned
    await jumpTo('pole-room-a');

    expect(gameState.currentPuzzle.id).toBe('pole-room-a');
    expect(ctx.getCreatures()).toHaveLength(0);
    expect(ctx.getInventorySlot(0).song).toEqual([C4]);
  });

  it('a creature released into an area lives there on, where it stood, after a prune', async () => {
    await ctx.tick(16);
    ctx.pressKey('r');
    await ctx.finishPole();
    await jumpTo('pole-room-b');
    ctx.pressKey('space');
    await ctx.finishPole();
    const [released] = ctx.getCreatures();
    released.position.x += 1.5; // it moved on since

    await jumpTo('pole-room-a');
    expect(PortalManager.getArea('pole-room-b')).toBeFalsy(); // pruned
    await jumpTo('pole-room-b');

    const creatures = ctx.getCreatures();
    expect(creatures).toHaveLength(1);
    expect(creatures[0].song).toEqual([C4]);
    expect(creatures[0].position.x).toBeCloseTo(16.5);
    expect(creatures[0].position.z).toBeCloseTo(12.5);
    expect(ctx.getInventorySlot(0)).toBeNull();
  });

  it('a released creature taken again is gone from where it was released', async () => {
    await ctx.tick(16);
    ctx.pressKey('r');
    await ctx.finishPole();
    await jumpTo('pole-room-b');
    ctx.pressKey('space');
    await ctx.finishPole();
    await ctx.tick(16); // out, alive, in reach again
    ctx.pressKey('r');
    await ctx.finishPole();

    await jumpTo('pole-room-a');
    await jumpTo('pole-room-b');

    expect(ctx.getCreatures()).toHaveLength(0);
    expect(gameState.player.inventory.filter(Boolean)).toHaveLength(1);
  });

  it('a new world starts with every puzzle creature back where it began', async () => {
    await ctx.tick(16);
    ctx.pressKey('r');
    await ctx.finishPole();

    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));

    expect(ctx.getCreatures()).toHaveLength(1);
  });
});
