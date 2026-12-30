/** @jest-environment jsdom */
/**
 * Shut down and pick up where you left off (core/SaveGame): a world saved,
 * everything torn down, and the world entered again from its save — in both
 * the room the player stands in and one long since left (pruned).
 */
import gameState from 'core/GameState';
import SaveGame from 'core/SaveGame';
import HintMemory from 'core/HintMemory';
import WorldMemory from 'core/WorldMemory';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import CameraController from 'core/CameraController';
import { WORLD_SCALE } from 'core/constants';

const C4 = { pitch: 'C4', length: '1/4' };
const E4 = { pitch: 'E4', length: '1/4' };
const G4 = { pitch: 'G4', length: '1/4' };

const creature = (x, z, song) => ({
  type: 'creature',
  position: { x, y: 0, z },
  data: { song, interval: 4, audibleRange: 10 },
});
const gate = (id, x, z, to) => ({
  type: 'gate',
  id,
  facing: 'north',
  position: { x, y: 0, z },
  song: [E4],
  ...(to && { link: to }),
});
const room = (id, entities) => ({
  id,
  name: id,
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 1, y: 0, z: 1 },
  entities,
});

let rooms;
const copy = (value) => JSON.parse(JSON.stringify(value));
const AT = (x, z) => ({ x: x * WORLD_SCALE, y: 0, z: z * WORLD_SCALE });

beforeEach(() => {
  localStorage.clear();
  rooms = [
    room('save-a', [creature(6, 6, [C4]), creature(9, 9, [G4]), gate('g1', 3, 1)]),
    room('save-b', [creature(6, 6, [G4])]),
    room('save-door-1', [gate('out', 5, 5, { puzzleId: 'save-door-2', gateId: 'in' })]),
    room('save-door-2', [gate('in', 5, 5, { puzzleId: 'save-door-1', gateId: 'out' })]),
  ];
  global.fetch = jest.fn((url) => {
    const data = rooms.find((r) => url.endsWith(`/${r.id}.json`));
    return Promise.resolve({ ok: !!data, statusText: '', json: () => Promise.resolve(copy(data)) });
  });
});

afterEach(() => {
  SaveGame.end();
  PortalManager.reset();
  gameState.reset();
  gameState.mode = 'MENU';
  delete global.fetch;
});

async function enter(id) {
  PuzzleLoader.clearCache();
  const puzzle = await PuzzleLoader.load(id);
  PortalManager.enterWorld(puzzle);
  SaveGame.begin(puzzle);
  gameState.mode = 'PLAYING';
  await ctx.tick(16);
}

/** Save, tear everything down, and enter the world again from its save. */
async function shutDownAndComeBack(entryId) {
  SaveGame.tick(1);
  expect(SaveGame.save()).toBe(true);
  SaveGame.end();
  PortalManager.reset();
  gameState.reset();
  HintMemory.reset();
  PuzzleLoader.clearCache();
  const saved = SaveGame.load(entryId);
  const ids = new Set([saved.areaId]);
  [...saved.memory.states, ...saved.memory.absorbed].forEach(([id]) => ids.add(id));
  const puzzles = new Map();
  for (const id of ids) puzzles.set(id, await PuzzleLoader.load(id)); // eslint-disable-line no-await-in-loop
  PortalManager.enterWorld(puzzles.get(saved.areaId), saved, puzzles);
  gameState.mode = 'PLAYING';
  return saved;
}

const singing = (pitch) => ctx.getCreatures().find((c) => c.song[0].pitch === pitch);
const gateOf = (id) => ctx.getGates().find((g) => g.gateId === id);

describe('A world saved and entered again', () => {
  it('has the player where they stood, looking the same way', async () => {
    await enter('save-a');
    ctx.setPlayerPosition(AT(4, 7));
    gameState.camera.viewCenter = [1.2, -0.3];
    const view = CameraController.getView(gameState);
    const position = { ...gameState.player.position };

    await shutDownAndComeBack('save-a');

    expect(gameState.player.position).toEqual(position);
    const now = CameraController.getView(gameState);
    expect(now[0]).toBeCloseTo(view[0]);
    expect(now[1]).toBeCloseTo(view[1]);
  });

  it('has an opened gate open and a moved creature where it was, on its beat, in its voice', async () => {
    await enter('save-a');
    gateOf('g1').open();
    singing('C4').position.x += 2;
    const { x } = singing('C4').position;
    const voice = singing('C4').instrument.getVoice();
    await ctx.advanceBeats(5.5);
    const beat = gameState.musicalClock.getCurrentBeat();

    await shutDownAndComeBack('save-a');

    expect(gameState.musicalClock.getCurrentBeat()).toBeCloseTo(beat);
    expect(gateOf('g1').isOpen).toBe(true);
    expect(WorldMemory.hasOpened('save-a', 'g1')).toBe(true);
    expect(singing('C4').position.x).toBeCloseTo(x);
    expect(singing('C4').instrument.getVoice()).toEqual(voice);
    expect(singing('C4').nextSingBeat % 4).toBeCloseTo(0);
    expect(singing('C4').nextSingBeat).toBeGreaterThanOrEqual(beat);
  });

  it('remembers a room left behind, and what is in the strip', async () => {
    await enter('save-a');
    // The pole takes C4 (AbsorbManager's part of it)
    const taken = singing('C4');
    const inSlot = { id: 'creature_1', spec: taken.toSpec(), colour: [1, 0, 0], css: 'red' };
    // (an older save's strip: it could hold empty slots)
    gameState.player.inventory = [null, inSlot, null];
    gameState.player.activeSlot = 2;
    WorldMemory.absorb(taken);
    taken.area.entityManager.remove(taken.id);
    singing('G4').position.z -= 3;
    const { z } = singing('G4').position;
    HintMemory.retire('move');
    await PortalManager.teleportToWaystone({ puzzleId: 'save-b', position: AT(1, 1) });
    expect(PortalManager.getArea('save-a')).toBeFalsy();

    const saved = await shutDownAndComeBack('save-a');

    expect(saved.areaId).toBe('save-b');
    expect(gameState.currentPuzzle.id).toBe('save-b');
    expect(gameState.player.inventory).toHaveLength(1);
    expect(gameState.player.inventory[0].spec.song).toEqual([C4]);
    expect(gameState.player.activeSlot).toBe(0);
    expect(saved.hints).toContain('move');
    await PortalManager.teleportToWaystone({ puzzleId: 'save-a', position: AT(1, 1) });
    expect(singing('C4')).toBeUndefined(); // in the strip, never also here
    expect(singing('G4').position.z).toBeCloseTo(z);
  });

  it('has a released creature where it was let out, twice over', async () => {
    await enter('save-a');
    const moved = singing('C4');
    WorldMemory.absorb(moved);
    moved.area.entityManager.remove(moved.id);
    const Creature = moved.constructor;
    const out = new Creature(AT(2, 8), moved.toSpec());
    gameState.activeArea.entityManager.add(out);
    WorldMemory.release(out, 'save-a');

    await shutDownAndComeBack('save-a');
    SaveGame.begin(gameState.currentPuzzle);
    await shutDownAndComeBack('save-a');

    expect(ctx.getCreatures().filter((c) => c.song[0].pitch === 'C4')).toHaveLength(1);
    expect(singing('C4').position.x).toBeCloseTo(2 * WORLD_SCALE);
  });

  it('does not throw the player back through the door they stand in', async () => {
    await enter('save-door-1');
    await ctx.advanceMs(200);
    gateOf('out').open();
    await ctx.advanceMs(50);
    ctx.setPlayerPosition(AT(5, 5));
    await ctx.advanceMs(200);
    expect(gameState.currentPuzzle.id).toBe('save-door-2');

    await shutDownAndComeBack('save-door-1');
    await ctx.advanceMs(500);

    expect(gateOf('in').isOpen).toBe(true);
    expect(gameState.currentPuzzle.id).toBe('save-door-2');
  });

  it('gives each entity its own state back after the level was edited', async () => {
    await enter('save-a');
    gateOf('g1').open();
    singing('G4').position.x += 2;
    const { x } = singing('G4').position;
    SaveGame.tick(1);
    SaveGame.save();
    // An entity put in at the front: every index moves; C4 has a new song
    rooms[0].entities.unshift(gate('new', 8, 1));
    rooms[0].entities[1].data.song = [E4];
    SaveGame.tick(1);

    await shutDownAndComeBack('save-a');

    expect(gateOf('g1').isOpen).toBe(true);
    expect(gateOf('new').isOpen).toBe(false);
    expect(singing('G4').position.x).toBeCloseTo(x);
    expect(singing('E4').position.x).toBeCloseTo(6 * WORLD_SCALE);
  });

  it('starts the player at the spawn when the floor they stood on is gone, or walled over', async () => {
    const tiles = (x1, x2) => [{ elevation: 0, x1, z1: 0, x2, z2: 9 }];
    rooms[0].tiles = tiles(0, 9);
    await enter('save-a');
    gameState.player.position = { ...AT(5, 5), y: gameState.player.position.y };
    SaveGame.tick(1);
    SaveGame.save();

    rooms[0].entities.push({ type: 'wall', position: { x: 5, y: 0, z: 5 } });
    await shutDownAndComeBack('save-a');
    expect(gameState.player.position).toMatchObject({ x: WORLD_SCALE, z: WORLD_SCALE });

    // The whole level built again elsewhere
    SaveGame.begin(rooms[0]);
    gameState.player.position = { ...AT(4, 4), y: gameState.player.position.y };
    rooms[0].tiles = tiles(40, 49);
    rooms[0].playerStart = { x: 41, y: 0, z: 1 };
    await shutDownAndComeBack('save-a');
    expect(gameState.player.position).toMatchObject({ x: 41 * WORLD_SCALE, z: WORLD_SCALE });
  });

  it('loads a level whose creature, gate or fountain has no song yet', async () => {
    const warned = jest.spyOn(console, 'warn').mockImplementation(() => {});
    rooms[0].entities.push(
      creature(2, 2, []),
      { ...gate('blank', 8, 8), song: [] },
      { type: 'fountain', position: { x: 2, y: 0, z: 8 } }
    );
    await enter('save-a');

    expect(gameState.activeArea.unsung).toEqual(['creature', 'gate', 'fountain']);
    expect(ctx.getCreatures()).toHaveLength(2);
    await ctx.tick(16);
    expect(gateOf('blank').isOpen).toBe(false);
    expect(warned).toHaveBeenCalledTimes(3);
    warned.mockRestore();
  });
});

describe('Saves', () => {
  it('are written as the world is played, every ten seconds', async () => {
    await enter('save-a');
    SaveGame.tick(9);
    await ctx.advanceMs(20);
    expect(SaveGame.load('save-a')).toBeNull();
    SaveGame.tick(1.5);
    await ctx.advanceMs(1100);
    expect(SaveGame.load('save-a').areaId).toBe('save-a');
  });

  it('are left alone by a window that has not been played since', async () => {
    await enter('save-a');
    SaveGame.tick(1);
    SaveGame.save();
    localStorage.setItem('resound-save:save-a', '"newer, from another window"');
    SaveGame.save();
    expect(localStorage.getItem('resound-save:save-a')).toBe('"newer, from another window"');
  });

  it('list the world last played first, and skip what they cannot read', () => {
    const save = (id, savedAt) =>
      localStorage.setItem(
        `resound-save:${id}`,
        JSON.stringify({ version: 1, entryId: id, savedAt })
      );
    save('older', 1);
    save('newer', 2);
    localStorage.setItem('resound-save:broken', '{');
    localStorage.setItem('resound-save:future', '{"version":99}');
    expect(SaveGame.list().map((s) => s.entryId)).toEqual(['newer', 'older']);
  });

  it('a world started over keeps its old save aside', async () => {
    await enter('save-a');
    SaveGame.tick(1);
    SaveGame.save();
    SaveGame.setAside('save-a');
    expect(SaveGame.load('save-a')).toBeNull();
    expect(localStorage.getItem('resound-save-aside:save-a')).toContain('"save-a"');
  });

  it('say so when they cannot be written', async () => {
    await enter('save-a');
    SaveGame.tick(1);
    const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage full');
    });
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(SaveGame.save()).toBe(false);
    expect(SaveGame.error).toBe('storage full');
    write.mockRestore();
    logged.mockRestore();
  });
});
