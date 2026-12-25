/**
 * Round 22's E25 faults (CONTEXT-WORLD.md section 10):
 *  10.2 an area rebuilt from WorldMemory keeps its open gates' keys singing: a door's freeze key
 *       is the pair's canonical id from the level data (not from whether the far face is
 *       loaded), and a gate's first watch after it is built only learns what is already in its
 *       ear (a creature another gate marked seen that frame is not a newcomer);
 *  10.3 a hushed creature's reach is derived every frame like any creature's: one hushed out of
 *       reach can be taken once the player stands by it, one hushed in reach is not takeable from
 *       anywhere else (another area included). Without it a creature hushed out of reach could
 *       never be taken: a soft-lock.
 *  row 1 (section 7.1's table): a chord gate rebuilt CLOSED settles before it opens, however whole
 *       its chord is on its first frame; one rebuilt open stays open on that frame.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import { CHORD_SETTLE_BEATS } from 'entities/Gate';
import { WORLD_SCALE } from 'core/constants';

const C4 = { pitch: 'C4', length: '1/4' };
const D4 = { pitch: 'D4', length: '1/4' };
const E4 = { pitch: 'E4', length: '1/4' };
const AT = (x, z) => ({ x: x * WORLD_SCALE, y: 0, z: z * WORLD_SCALE });

// Room A: a plain gate W and a door H (to room AAA, whose id sorts BEFORE room A's, so a key built
// with the partner loaded differs from one built without it), a key in both ears. Room B: nowhere
// (a jump to it prunes A and AAA; a jump back rebuilds A, and AAA loads later, in idle time).
const ROOM_A = {
  id: 'rebuild-room-a',
  name: 'Rebuild room A',
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 10, y: 0, z: 10 },
  entities: [
    { type: 'gate', id: 'w', position: { x: 3, y: 0, z: 2 }, song: [C4] },
    {
      type: 'gate',
      id: 'h',
      facing: 'north',
      link: { puzzleId: 'aaa-rebuild-partner', gateId: 'h' },
      position: { x: 5, y: 0, z: 2 },
      song: [C4],
    },
    {
      type: 'creature',
      position: { x: 4, y: 0, z: 3 },
      data: { song: [C4], interval: 4, audibleRange: 15 },
    },
  ],
};
const ROOM_AAA = {
  id: 'aaa-rebuild-partner',
  name: 'Rebuild partner',
  difficulty: 1,
  gridSize: 8,
  tempo: 120,
  playerStart: { x: 4, y: 0, z: 4 },
  entities: [
    {
      type: 'gate',
      id: 'h',
      facing: 'south',
      link: { puzzleId: 'rebuild-room-a', gateId: 'h' },
      position: { x: 4, y: 0, z: 6 },
      song: [C4],
    },
  ],
};
const ROOM_B = {
  id: 'rebuild-room-b',
  name: 'Rebuild room B',
  difficulty: 1,
  gridSize: 6,
  tempo: 120,
  playerStart: { x: 1, y: 0, z: 1 },
  entities: [],
};
// Room C: a chord gate and the two drones of its chord, all in its ear from the start
const w1 = (pitch) => ({ pitch, length: '1/1' });
const drone = (pitch, x) => ({
  type: 'creature',
  position: { x, y: 0, z: 4 },
  data: { song: [w1(pitch)], interval: 4, audibleRange: 15, maxSpeed: 0, drone: true },
});
const ROOM_C = {
  id: 'rebuild-room-c',
  name: 'Rebuild room C',
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 10, y: 0, z: 10 },
  entities: [
    {
      type: 'gate',
      id: 'c',
      position: { x: 3, y: 0, z: 2 },
      song: [[w1('C4'), w1('E4')]],
      mode: 'chord',
    },
    drone('C4', 2),
    drone('E4', 5),
  ],
};
const ROOMS = [ROOM_A, ROOM_AAA, ROOM_B, ROOM_C];

beforeEach(() => {
  global.fetch = jest.fn((url) => {
    const data = ROOMS.find((room) => url.endsWith(`/${room.id}.json`));
    return Promise.resolve({
      ok: !!data,
      statusText: data ? 'OK' : 'Not Found',
      json: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
    });
  });
  PuzzleLoader.clearCache();
  gameState.mode = 'PLAYING';
  gameState.camera.viewCenter = [0, 0];
});

afterEach(() => {
  PortalManager.reset();
  delete global.fetch;
  gameState.mode = 'MENU';
});

const jumpTo = async (puzzleId, where = AT(1, 1)) => {
  await PortalManager.teleportToWaystone({ puzzleId, position: where });
  await ctx.tick(16);
};
const gateOf = (area, id) => area.entities.find((e) => e.type === 'gate' && e.gateId === id);
const creaturesOf = (area) => area.entities.filter((e) => e.type === 'creature');

describe('10.2: an area rebuilt with an open door keeps its keys singing', () => {
  it('a door key is the pair canonical id, whether or not the far face is loaded', async () => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));
    const h = gateOf(PortalManager.getArea('rebuild-room-a'), 'h');
    const alone = h.e25Key();
    await jest.runAllTimersAsync(); // the partner loads
    expect(PortalManager.getArea('aaa-rebuild-partner')).toBeTruthy();
    expect(h.e25Key()).toBe(alone);
    expect(alone).toBe('aaa-rebuild-partner:h');
    expect(gateOf(PortalManager.getArea('aaa-rebuild-partner'), 'h').e25Key()).toBe(alone);
  });

  it('pruned and rebuilt, the keys of W and of the door are not hushed', async () => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));
    await jest.runAllTimersAsync();
    const areaA = PortalManager.getArea('rebuild-room-a');
    gateOf(areaA, 'w').open();
    gateOf(areaA, 'h').open();
    await ctx.tick(100);
    const [key] = creaturesOf(areaA);
    expect(key._frozenBy.size).toBe(2);
    expect(key.hushed).toBeFalsy();

    await jumpTo('rebuild-room-b');
    expect(PortalManager.getArea('rebuild-room-a')).toBeFalsy();
    await jumpTo('rebuild-room-a', AT(10, 10)); // rebuilt; its partner not loaded yet
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.advanceBeats(2);
    }
    await jest.runAllTimersAsync(); // the partner comes back too
    await ctx.advanceBeats(4);
    const rebuilt = PortalManager.getArea('rebuild-room-a');
    const [again] = creaturesOf(rebuilt);
    expect(again).not.toBe(key);
    expect(gateOf(rebuilt, 'h').isOpen).toBe(true);
    expect(again.hushed).toBeFalsy();
    expect([...again._frozenBy].sort()).toEqual(['aaa-rebuild-partner:h', 'rebuild-room-a:w']);
  });

  it('a creature let out into an open field (singing, not a key) sings on after a rebuild', async () => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));
    await jest.runAllTimersAsync();
    const areaA = PortalManager.getArea('rebuild-room-a');
    gateOf(areaA, 'w').open();
    gateOf(areaA, 'h').open();
    await ctx.tick(100);
    // let out into the field (a release is not a drift): it sings
    ctx.setInventorySlot(0, { song: [D4], interval: 64, audibleRange: 15, size: 0.9, maxSpeed: 8 });
    ctx.setPlayerPosition(AT(4, 5.5));
    gameState.camera.viewCenter = [0, 0];
    await ctx.tick(16);
    ctx.pressKey('space');
    await ctx.finishPole();
    await ctx.advanceBeats(2);
    const out = creaturesOf(areaA).find((c) => c.song[0].pitch === 'D4');
    expect(out).toBeTruthy();
    expect(out.hushed).toBeFalsy();
    await jumpTo('rebuild-room-b');
    await jumpTo('rebuild-room-a', AT(10, 10));
    await ctx.advanceBeats(4);
    const rebuilt = PortalManager.getArea('rebuild-room-a');
    const singer = creaturesOf(rebuilt).find((c) => c.song[0].pitch === 'D4');
    expect(singer).toBeTruthy();
    expect(singer.hushed).toBeFalsy();
  });
});

describe('10.3: a hushed creature is takeable exactly where a singing one would be', () => {
  const ROOM = {
    id: 'reach-room',
    name: 'Reach room',
    difficulty: 1,
    gridSize: 14,
    tempo: 120,
    playerStart: { x: 12, y: 0, z: 12 },
    entities: [{ type: 'gate', id: 'g', position: { x: 3, y: 0, z: 2 }, song: [E4] }],
  };

  it('hushed out of reach, it is takeable once the player stands by it facing it (no soft-lock)', async () => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM))));
    const [gate] = ctx.getGates();
    gate.open();
    const c = ctx.addCreature({ position: AT(3, 7), song: [D4], interval: 64, audibleRange: 10 });
    await ctx.tick(50);
    c.push(0, -3 * WORLD_SCALE); // drifts toward the gate's ear: hushed at its edge
    expect(c.hushed).toBe(true);
    await ctx.tick(50);
    expect(c.isAbsorbable).toBe(false); // the player is far off

    ctx.setPlayerPosition({ x: c.position.x, y: 0, z: c.position.z + 1.5 });
    gameState.camera.viewCenter = [0, 0]; // facing north, at it
    await ctx.tick(50);
    expect(c.isAbsorbable).toBe(true);
    expect(gameState.absorb.inRange).toContain(c);

    ctx.pressKey('r');
    await ctx.finishPole();
    expect(ctx.getInventorySlot(0)).toEqual(expect.objectContaining({ song: [D4] }));
  });

  it('hushed in reach, it leaves reach when the player walks away', async () => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM))));
    const [gate] = ctx.getGates();
    gate.open();
    const c = ctx.addCreature({ position: AT(3, 7), song: [D4], interval: 64, audibleRange: 10 });
    ctx.setPlayerPosition({ x: c.position.x, y: 0, z: c.position.z + 1.5 });
    await ctx.tick(50);
    expect(c.isAbsorbable).toBe(true);
    c.hush(gate);
    ctx.setPlayerPosition(AT(12, 12));
    await ctx.tick(50);
    expect(c.isAbsorbable).toBe(false);
    expect(gameState.absorb.inRange).not.toContain(c);
  });
});

describe('row 1: the chord gate of a pruned area is judged like any other once rebuilt', () => {
  const beatNow = () => gameState.musicalClock.getCurrentBeat();
  const enterC = async (beats) => {
    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_C))));
    for (let b = 0; b < beats * 4; b += 1) await ctx.advanceBeats(1 / 4); // eslint-disable-line no-await-in-loop
    return gateOf(PortalManager.getArea('rebuild-room-c'), 'c');
  };
  /** Beats from the first frame the rebuilt gate runs to the frame it opens. */
  const settles = async (gate) => {
    const from = beatNow();
    for (let i = 0; i < 64 && !gate.isOpen; i += 1) await ctx.advanceBeats(1 / 16); // eslint-disable-line no-await-in-loop
    return beatNow() - from;
  };

  it('pruned while its chord was still settling, it settles afresh: not open on its first frames', async () => {
    const before = await enterC(CHORD_SETTLE_BEATS / 2);
    expect(before.isOpen).toBe(false);
    await jumpTo('rebuild-room-b');
    expect(PortalManager.getArea('rebuild-room-c')).toBeFalsy();
    await ctx.advanceBeats(8); // nothing of the pruned area is judged meanwhile
    expect(before.isOpen).toBe(false);

    await jumpTo('rebuild-room-c', AT(10, 10));
    const gate = gateOf(PortalManager.getArea('rebuild-room-c'), 'c');
    expect(gate).not.toBe(before);
    expect(gate.isOpen).toBe(false);
    const took = await settles(gate);
    expect(gate.isOpen).toBe(true);
    expect(took).toBeGreaterThan(CHORD_SETTLE_BEATS * 0.8);
    expect(took).toBeLessThan(CHORD_SETTLE_BEATS + 0.6);
  });

  it('pruned open, it is open on its first frame and stays so', async () => {
    const before = await enterC(CHORD_SETTLE_BEATS * 3);
    expect(before.isOpen).toBe(true);
    await jumpTo('rebuild-room-b');
    await jumpTo('rebuild-room-c', AT(10, 10));
    const gate = gateOf(PortalManager.getArea('rebuild-room-c'), 'c');
    expect(gate).not.toBe(before);
    for (let i = 0; i < 12; i += 1) {
      expect(gate.isOpen).toBe(true);
      await ctx.advanceBeats(1 / 8); // eslint-disable-line no-await-in-loop
    }
  }, 20000);
});
