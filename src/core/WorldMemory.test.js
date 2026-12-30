/**
 * The world forgets nothing (core/WorldMemory, ruled 2026-11-23). An area
 * beyond the doors next to the player is pruned and built again from its
 * puzzle on the next visit — and comes back as it was left: a creature
 * pushed off its spot stands where it was pushed, singing on the beat it
 * had, in its own voice; an opened gate is open; an activated fountain
 * stays activated; the waystone last stood on is still gold. A new world
 * starts afresh.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import { WORLD_SCALE } from 'core/constants';

const C4 = { pitch: 'C4', length: '1/4' };
const E4 = { pitch: 'E4', length: '1/4' };
const G4 = { pitch: 'G4', length: '1/4' };

// Two rooms with no door between them: a jump (the waystone gate's
// teleport) from one prunes the other, and a jump back rebuilds it
const ROOM_A = {
  id: 'memory-room-a',
  name: 'Memory room A',
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 1, y: 0, z: 1 },
  entities: [
    {
      type: 'creature',
      position: { x: 6, y: 0, z: 6 },
      data: { song: [C4], interval: 4, audibleRange: 10 },
    },
    { type: 'gate', id: 'gate-1', position: { x: 3, y: 0, z: 1 }, song: [E4] },
    { type: 'fountain', position: { x: 1, y: 0, z: 3 }, song: [G4] },
    { type: 'cleanser', position: { x: 10, y: 0, z: 10 } }, // a waystone, by its old name
  ],
};
const ROOM_B = {
  id: 'memory-room-b',
  name: 'Memory room B',
  difficulty: 1,
  gridSize: 6,
  tempo: 120,
  playerStart: { x: 1, y: 0, z: 1 },
  entities: [],
};
const AT = (x, z) => ({ x: x * WORLD_SCALE, y: 0, z: z * WORLD_SCALE });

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
  gameState.mode = 'PLAYING';
});

afterEach(() => {
  delete global.fetch;
  gameState.mode = 'MENU';
});

const jumpTo = async (puzzleId, where = AT(1, 1)) => {
  await PortalManager.teleportToWaystone({ puzzleId, position: where });
  await ctx.tick(16);
};

/** Away to room B (room A is pruned) and back (it is built again). */
const awayAndBack = async () => {
  await jumpTo('memory-room-b');
  expect(PortalManager.getArea('memory-room-a')).toBeFalsy();
  await jumpTo('memory-room-a');
};

const creatureOf = () => ctx.getCreatures()[0];

describe('An area pruned and built again comes back as it was left', () => {
  it('a creature pushed off its spot stands where it was pushed', async () => {
    await ctx.tick(16);
    const before = creatureOf();
    before.velocity.x = before.maxSpeed; // a shove east, as a dissonance gives
    await ctx.advanceMs(1500);
    const pushedTo = { ...before.position };
    expect(pushedTo.x).toBeGreaterThan(6 * WORLD_SCALE + 0.5);

    await awayAndBack();

    const after = creatureOf();
    expect(after).not.toBe(before); // built again...
    expect(after.position.x).toBeCloseTo(pushedTo.x, 1); // ...where it was left
    expect(after.position.z).toBeCloseTo(pushedTo.z, 1);
  });

  it('a creature the player walked into stands where they pushed it', async () => {
    await ctx.tick(16);
    const before = creatureOf();
    // Just south of it, walking north into it for a second (core/CreaturePush)
    ctx.setPlayerPosition({ x: before.position.x, z: before.position.z + 1.35 });
    ctx.holdKey('w');
    await ctx.advanceMs(1000);
    ctx.releaseKey('w');
    const pushedTo = { ...before.position };
    expect(pushedTo.z).toBeLessThan(6 * WORLD_SCALE - 3);

    await awayAndBack();

    const after = creatureOf();
    expect(after).not.toBe(before);
    expect(after.position.x).toBeCloseTo(pushedTo.x, 1);
    expect(after.position.z).toBeCloseTo(pushedTo.z, 1);
  });

  it('a creature whose floor is walled over by an edit stands on the nearest open floor', async () => {
    const creature = gameState.entities.find((e) => e.type === 'creature');
    creature.position.x = AT(6.4, 6).x;
    await jumpTo('memory-room-b');
    // The designer edits the level: a wall now stands on that cell
    PuzzleLoader.clearCache();
    ROOM_A.entities.push({ type: 'wall', position: { x: 6, y: 0, z: 6 } });
    try {
      await jumpTo('memory-room-a');
    } finally {
      ROOM_A.entities.pop();
    }
    const back = gameState.entities.find((e) => e.type === 'creature');
    expect(back.position.x).toBeCloseTo(AT(7, 6).x);
    expect(back.position.z).toBeCloseTo(AT(7, 6).z);
  });

  it('a creature keeps singing on its beat across the prune (the world clock, not the rebuild)', async () => {
    // It sings C4 every 4 beats from beat 0. A creature built afresh at
    // beat 5.5 would start on beat 6: off its old beat by two
    await ctx.advanceBeats(4.5);
    await jumpTo('memory-room-b');
    await ctx.advanceBeats(1);
    await jumpTo('memory-room-a');
    const creature = creatureOf();
    ctx.clearEmittedNotes();
    await ctx.advanceBeats(10);

    const onsets = ctx
      .getEmittedNotes()
      .filter((note) => note.source === creature.id)
      .map((note) => note.capturedAtBeat);
    expect(onsets.length).toBeGreaterThan(1);
    onsets.forEach((beat) => expect(beat % 4).toBeCloseTo(0, 1));
  });

  it('a creature keeps its voice (the timbre it rolled) across the prune', async () => {
    const was = creatureOf().instrument.getVoice();
    expect(was.vibratoRate).toEqual(expect.any(Number));

    await awayAndBack();

    expect(creatureOf().instrument.getVoice()).toEqual(was);
  });

  it('an opened gate is still open (and does not count a new opening)', async () => {
    ctx.setPlayerPosition(AT(3, 2.4)); // beside the gate, never through it
    ctx.startSinging([E4]);
    await ctx.advanceBeats(2);
    ctx.stopSinging();
    const [opened] = ctx.getGates();
    expect(opened.openings).toBe(1);
    const { openings } = opened;

    await awayAndBack();

    const [gate] = ctx.getGates();
    expect(gate).not.toBe(opened);
    expect(ctx.isGateOpen(gate)).toBe(true);
    expect(gate.openings).toBe(openings);
  });

  it('a gate its song opened comes back open and stays open, no loop going on', async () => {
    ctx.startSinging(ctx.getGates()[0].requiredSong);
    await ctx.advanceBeats(4);
    expect(ctx.isGateOpen(ctx.getGates()[0])).toBe(true);

    await awayAndBack();

    const [gate] = ctx.getGates();
    expect(ctx.isGateOpen(gate)).toBe(true);
    await ctx.advanceBeats(12);
    expect(ctx.isGateOpen(gate)).toBe(true);
  });

  it('an activated fountain stays activated, its song not played again', async () => {
    ctx.setPlayerPosition(AT(1, 2.4));
    ctx.startSinging([G4]);
    await ctx.advanceBeats(2);
    ctx.stopSinging();
    const activated = gameState.activeArea.entityManager.getByType('fountain')[0];
    expect(ctx.isFountainActive(activated)).toBe(true);
    gameState.mode = 'PLAYING'; // (an activated fountain pauses the game)

    await awayAndBack();

    const [fountain] = gameState.activeArea.entityManager.getByType('fountain');
    expect(fountain).not.toBe(activated);
    expect(ctx.isFountainActive(fountain)).toBe(true);
    expect(fountain.instrument.playbackState.isPlaying).toBe(false);
  });

  it('the waystone last stood on is still the gold one', async () => {
    ctx.setPlayerPosition(AT(10, 10));
    await ctx.tick(16);
    const claimed = { ...gameState.activeWaystone };

    await awayAndBack();

    const [tile] = gameState.activeArea.entityManager.getByType('waystone');
    expect(gameState.activeWaystone).toEqual(claimed);
    expect(tile.isActiveWaystone()).toBe(true);
  });

  it('a new world starts afresh: nothing it remembers carries over', async () => {
    await ctx.tick(16);
    creatureOf().velocity.x = creatureOf().maxSpeed;
    await ctx.advanceMs(1500);
    await jumpTo('memory-room-b'); // pruned: remembered

    PortalManager.enterWorld(PuzzleLoader.validate(JSON.parse(JSON.stringify(ROOM_A))));

    expect(creatureOf().position).toEqual(expect.objectContaining(AT(6, 6)));
  });
});
