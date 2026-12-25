/**
 * An AMBIENT voice sings for the player only. No gate hears
 * it by any path (timed or chord, its keys, its field, its wakes), it
 * is no force source and feels none, the pole cannot take it, it is no body;
 * with `ambientAfter` it is hidden and silent until that gate first opens
 * (remembered by the world, even for a gate in an area not loaded), then
 * sings from its next period start on its phase.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import ListeningManager from 'core/ListeningManager';
import WorldMemory from 'core/WorldMemory';
import CollisionDetector from 'core/CollisionDetector';
import Creature from 'entities/Creature';
import { WORLD_SCALE } from 'core/constants';

const C4 = { pitch: 'C4', length: '1/4' };
const CS4 = { pitch: 'C#4', length: '1/4' };
const MS_PER_BEAT = 500; // 120 bpm

const FRAMES = [17, 17, 16, 17];
let frameIndex = 0;
async function frame() {
  const ms = FRAMES[frameIndex % FRAMES.length];
  frameIndex += 1;
  await jest.advanceTimersByTimeAsync(ms);
  const dt = ms / 1000;
  gameState.musicalClock.update(dt);
  PortalManager.updateAreas(dt);
  PortalManager.update();
  AbsorbManager.update(dt);
}
async function runBeats(beats) {
  const end = Date.now() + beats * MS_PER_BEAT;
  while (Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    await frame();
  }
}

function enter(entities, playerStart = { x: 10, y: 0, z: 10 }) {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'ambient-room',
      name: 'Ambient room',
      difficulty: 1,
      gridSize: 12,
      tempo: 120,
      playerStart,
      entities,
    })
  );
  return gameState.activeArea;
}
const creatures = () => ctx.getCreatures();
const gate = (id) => ctx.getGates().find((g) => g.gateId === id);

describe('Ambient voices', () => {
  afterEach(() => {
    PortalManager.reset();
  });

  it('no gate hears it: a timed gate and a chord gate wanting exactly its pitch stay shut, hearing nothing', async () => {
    enter([
      { type: 'gate', id: 'timed', position: { x: 4, y: 0, z: 3 }, song: [C4] },
      {
        type: 'gate',
        id: 'chord',
        mode: 'chord',
        position: { x: 6, y: 0, z: 3 },
        song: [{ pitch: 'C4', length: '1/1' }],
      },
      {
        type: 'creature',
        position: { x: 5, y: 0, z: 4 },
        data: { song: [C4], interval: 2, ambient: true },
      },
      {
        type: 'creature',
        position: { x: 5, y: 0, z: 5 },
        data: { song: [{ pitch: 'C4', length: '1/1' }], drone: true, ambient: true },
      },
    ]);
    const emit = jest.spyOn(ListeningManager, 'emitNote');
    await runBeats(12);
    const [timedVoice] = creatures();
    expect(
      timedVoice.soundingNotes.length + timedVoice.instrument.playbackState.isPlaying
    ).toBeTruthy(); // it sings
    expect(emit.mock.calls.filter(([n]) => n.sourceEntity && n.sourceEntity.ambient).length).toBe(
      0
    );
    expect(emit.mock.calls.filter(([n]) => n.pitch === 'C4').length).toBe(0); // the drone reports no bar either
    expect(gate('timed').isOpen).toBe(false);
    expect(gate('chord').isOpen).toBe(false);
    expect(gate('timed').capturedNotes.length).toBe(0);
    expect(gate('chord')._collectHeard(new Set()).size).toBe(0);
    expect(gate('chord')._sourcesInEar(new Set(), false).size).toBe(0);
    emit.mockRestore();
  });

  it('no force from it and none on it: a dissonant neighbour stays put, and so does the ambient voice', async () => {
    enter([
      {
        type: 'creature',
        position: { x: 5, y: 0, z: 5 },
        data: { song: [{ pitch: 'C4', length: '1/1' }], drone: true, ambient: true },
      },
      {
        type: 'creature',
        position: { x: 6, y: 0, z: 5 },
        data: { song: [{ pitch: 'C#4', length: '1/1' }], drone: true },
      },
    ]);
    const [amb, other] = creatures();
    const a0 = { ...amb.position };
    const o0 = { ...other.position };
    await runBeats(8);
    expect(other.position.x).toBeCloseTo(o0.x, 5); // a C#4 beside a C4 would be pushed away
    expect(other.position.z).toBeCloseTo(o0.z, 5);
    expect(amb.position.x).toBeCloseTo(a0.x, 5);
    expect(amb.position.z).toBeCloseTo(a0.z, 5);
    expect(other.heardNotes()).toEqual([]); // nor does it colour the others
    expect(amb.heardNotes()).toEqual([61]); // it hears them (its colour)
  });

  it('the pole never takes it and it is no body: no reach, no collision, no push', async () => {
    // the player one cell south of it, facing north (yaw 0)
    enter(
      [
        {
          type: 'creature',
          position: { x: 5, y: 0, z: 5 },
          data: { song: [CS4], interval: 2, ambient: true },
        },
      ],
      { x: 5, y: 0, z: 6, facing: 'north' }
    );
    const [amb] = creatures();
    await runBeats(2);
    expect(amb.isAbsorbable).toBe(false);
    expect(gameState.absorb.inRange).not.toContain(amb);
    expect(
      CollisionDetector.creaturesInTheWay(amb.position, 0.4, null, gameState.activeArea, [])
    ).toEqual([]);
    expect(CollisionDetector.creaturesBlockingPlayer(amb.position, 0.4, [])).toEqual([]);
    // the same creature, not ambient, is in reach (the control)
    const plain = new Creature(
      { x: 5 * WORLD_SCALE, y: 0, z: 5 * WORLD_SCALE },
      { song: [CS4], interval: 2 }
    );
    gameState.activeArea.entityManager.add(plain);
    await frame();
    expect(plain.isAbsorbable).toBe(true);
    expect(CollisionDetector.creaturesBlockingPlayer(plain.position, 0.4, [])).toContain(plain);
  });

  it('an open gate neither freezes nor hushes it, and no wake waits for it', async () => {
    enter([
      { type: 'gate', id: 'g', position: { x: 5, y: 0, z: 3 }, song: [C4] },
      {
        type: 'creature',
        position: { x: 5, y: 0, z: 4 },
        data: { song: [C4], interval: 64, ambient: true },
      },
    ]);
    const [amb] = creatures();
    gate('g').open();
    await runBeats(2);
    expect(amb._frozenBy ? amb._frozenBy.size : 0).toBe(0);
    expect(amb.hushed).toBeFalsy();
    expect(PortalManager._settleBeat(gameState.activeArea, ctx.getGates())).toBe(-Infinity);
  });

  it('ambientAfter: hidden and silent until its gate first opens, then it shows and sings from its next period start', async () => {
    enter([
      { type: 'gate', id: 'g', position: { x: 2, y: 0, z: 2 }, song: [C4] },
      {
        type: 'creature',
        position: { x: 8, y: 0, z: 8 },
        data: { song: [C4, CS4, C4, CS4], interval: 8, phase: 0, ambient: true, ambientAfter: 'g' },
      },
    ]);
    const [amb] = creatures();
    await runBeats(10);
    expect(amb.mesh.visible).toBe(false);
    expect(amb.instrument.playbackState.isPlaying).toBe(false);
    expect(amb.soundingNotes.length).toBe(0);
    gate('g').open();
    await frame();
    const beat = gameState.musicalClock.getCurrentBeat();
    expect(amb.mesh.visible).toBe(true);
    expect(amb.nextSingBeat % 8).toBe(0);
    expect(amb.nextSingBeat).toBeGreaterThanOrEqual(beat);
    expect(amb.nextSingBeat - beat).toBeLessThanOrEqual(8);
    await runBeats(amb.nextSingBeat - beat + 0.5);
    expect(amb.soundingNotes.length).toBeGreaterThan(0);
  });

  it('a gate in ANOTHER area that opened is remembered by the world (WorldMemory), loaded or not', async () => {
    enter([
      {
        type: 'creature',
        position: { x: 8, y: 0, z: 8 },
        data: {
          song: [C4],
          interval: 4,
          ambient: true,
          ambientAfter: { puzzleId: 'far-away', gateId: 'f' },
        },
      },
    ]);
    const [amb] = creatures();
    await runBeats(4);
    expect(amb.mesh.visible).toBe(false);
    WorldMemory.noteOpened('far-away', 'f'); // what Gate.open records, wherever the gate stands
    await frame();
    expect(amb.mesh.visible).toBe(true);
    expect(amb.ambientWaiting).toBe(false);
  });

  it('ambientLock: the first song after the trigger starts on the next beat of its lock (4 = the next world bar)', async () => {
    enter([
      { type: 'gate', id: 'g', position: { x: 2, y: 0, z: 2 }, song: [C4] },
      {
        type: 'creature',
        position: { x: 8, y: 0, z: 8 },
        data: {
          song: [C4, CS4, C4, CS4],
          interval: 16,
          phase: 0,
          ambient: true,
          ambientAfter: 'g',
          ambientLock: 4,
        },
      },
    ]);
    const [amb] = creatures();
    await runBeats(5.3);
    gate('g').open();
    await frame();
    const beat = gameState.musicalClock.getCurrentBeat();
    expect(amb.nextSingBeat % 4).toBe(0);
    expect(amb.nextSingBeat - beat).toBeLessThanOrEqual(4);
    expect(amb.nextSingBeat % 16).not.toBe(0); // not held back to its 16-beat period
  });

  it('saved and rebuilt (a prune): one still waiting keeps its written phase and waits; one singing comes back singing on its phase', async () => {
    enter([
      { type: 'gate', id: 'g', position: { x: 2, y: 0, z: 2 }, song: [C4] },
      {
        type: 'creature',
        position: { x: 8, y: 0, z: 8 },
        data: { song: [C4, CS4], interval: 8, phase: 2, ambient: true, ambientAfter: 'g' },
      },
    ]);
    const [amb] = creatures();
    await runBeats(3);
    const data = { song: amb.song, interval: 8, ambient: true, ambientAfter: 'g' };
    const waitingState = amb.saveState();
    expect(waitingState.spec.phase).toBe(2);
    expect(waitingState.ambientTriggered).toBe(false);
    WorldMemory.noteOpened('ambient-room', 'g');
    await frame();
    await runBeats(2);
    const singingState = amb.saveState();
    expect(singingState.ambientTriggered).toBe(true);
    const rebuilt = new Creature({ ...singingState.position }, { ...data, ...singingState.spec });
    rebuilt.restoreState(singingState);
    expect(rebuilt.ambientWaiting).toBe(false);
    expect(rebuilt.mesh.visible).toBe(true);
    expect(((rebuilt.nextSingBeat % 8) + 8) % 8).toBe(2);
  });

  it('it looks unlike a creature the pole can take (the eclipse), in its own song’s colour before its first note', async () => {
    enter([
      { type: 'gate', id: 'g', position: { x: 2, y: 0, z: 2 }, song: [C4] },
      {
        type: 'creature',
        position: { x: 6, y: 1, z: 6 },
        data: { song: [CS4], interval: 64, phase: 40, audibleRange: 9, ambient: true },
      },
      {
        type: 'creature',
        position: { x: 9, y: 0, z: 9 },
        data: { song: [CS4], interval: 64, phase: 40, audibleRange: 9 },
      },
    ]);
    const [voice, other] = creatures();
    await frame();
    expect([voice.look.ambient, other.look.ambient]).toEqual([true, false]);
    expect(voice.look.harmonyColour).not.toBeNull();
    expect(other.look.harmonyColour).toBeNull();
  });
});
