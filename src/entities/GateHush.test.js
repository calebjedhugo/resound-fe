/**
 * Round 25 (blind test 15): three E25 rules stated exactly. A door face
 * opened by its partner's mirror freezes nothing more; a hush STOPS the
 * creature's song (no later note reaches any gate); a face hushes only
 * creatures of its own area; and the hush flash shows the creature's own
 * colour (messiaenColour's `main` is a number). Each fails with E25R24=1.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import ListeningManager from 'core/ListeningManager';
import { WORLD_SCALE } from 'core/constants';
import portalLiveB from '../__tests__/fixtures/puzzles/portal-live-b.json';

const C4 = { pitch: 'C4', length: '1/4' };
const D4 = { pitch: 'D4', length: '1/4' };
const E4 = { pitch: 'E4', length: '1/4' };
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

function enterRoom() {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'solved-room-r25',
      name: 'Solved room',
      difficulty: 1,
      gridSize: 12,
      tempo: 120,
      playerStart: { x: 10, y: 0, z: 10 },
      entities: [{ type: 'gate', position: { x: 5, y: 0, z: 3 }, song: [C4] }],
    })
  );
  return ctx.getGates()[0];
}

async function enterDoor() {
  global.fetch = jest.fn((url) => {
    const match = url.match(/^\/puzzles\/([a-zA-Z0-9_-]+)\.json$/);
    if (match && match[1] === 'portal-live-b')
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(portalLiveB))),
      });
    return Promise.resolve({ ok: false, statusText: 'Not Found' });
  });
  ctx.loadPuzzle('portal-live-a');
  await jest.runAllTimersAsync();
  const [doorA] = ctx.getGates(); // (5,2) facing north -> world (15, 6)
  const areaB = PortalManager.getArea('portal-live-b');
  const doorB = areaB.entities.find((e) => e.type === 'gate' && e.gateId === 'door-b');
  return { doorA, doorB, areaB };
}

describe('E25, round 25: the rules blind test 15 had to guess', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a door face opened by its partner mirror freezes nothing more: one key set, decided when the door opened', async () => {
    const { doorA, doorB, areaB } = await enterDoor();
    const resident = areaB.entities.find((e) => e.type === 'creature'); // in B, beside door-b
    doorA.open(); // the door opens here (its ear covers both faces' areas)
    expect(resident._frozenBy && resident._frozenBy.has(doorA.e25Key())).toBe(true);
    // a creature put down in B in the same frame, before the mirror opens door-b
    const late = new resident.constructor(
      { x: 5 * WORLD_SCALE, y: 0, z: 5.5 * WORLD_SCALE },
      { song: [E4], interval: 64, audibleRange: 15 }
    );
    areaB.entityManager.add(late);
    expect(doorB.isOpen).toBe(false);
    await frame(); // PortalManager mirrors door-a's opening onto door-b
    expect(doorB.isOpen).toBe(true);
    expect(late._frozenBy ? late._frozenBy.size : 0).toBe(0);
    expect(late.hushed).toBeFalsy();
  });

  it('a hush STOPS the song: none of its later notes reaches any listener', async () => {
    const gate = enterRoom(); // world (15, 9); a range-15 creature's field: 15
    gate.open();
    const song = [D4, E4, D4, E4, D4, E4, D4, E4];
    const c = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      song,
      interval: 64,
    });
    const emit = jest.spyOn(ListeningManager, 'emitNote');
    await runBeats(2.2); // singing, two notes in
    const before = emit.mock.calls.filter(([n]) => n.sourceEntity === c).length;
    expect(before).toBeGreaterThan(0);
    c.push(0, -4); // into the field: hushed
    expect(c.hushed).toBe(true);
    await runBeats(8);
    const after = emit.mock.calls.filter(([n]) => n.sourceEntity === c).length;
    expect(after).toBe(before);
    expect(c.instrument.playbackState.isPlaying).toBe(false);
    expect(c.currentNote).toBeNull();
    emit.mockRestore();
  });

  it('a face hushes only creatures of its own area: the far face never hushes (nor flashes for) one of the other side', async () => {
    const { doorA, doorB } = await enterDoor();
    doorA.earRange = 6; // door-a's field: 6 units
    doorA.open();
    await frame();
    await frame(); // both faces open, their watches primed
    expect(doorB.isOpen).toBe(true);
    const mover = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 5 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    }); // 9 units from door-a
    await frame();
    await frame(); // it stood outside the field at both faces' last watch
    // carried into door-a's field by no push and no drift (only a watch can catch it)
    mover.position.z = 3.5 * WORLD_SCALE; // 4.5 units from door-a
    const flashB = jest.spyOn(doorB, 'flashHush');
    const flashA = jest.spyOn(doorA, 'flashHush');
    doorB._e25Watch(); // the face in the OTHER area looks first
    expect(mover.hushed).toBeFalsy();
    expect(flashB).not.toHaveBeenCalled();
    doorA._e25Watch(); // its own area's face
    expect(mover.hushed).toBe(true);
    expect(flashA).toHaveBeenCalledTimes(1);
  });

  it('the gate that hushed it flashes in the creature own colour (a numeric 0xRRGGBB), not white', async () => {
    const gate = enterRoom();
    gate.open();
    gate.update(0.016);
    const c = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    c.push(0, -4);
    expect(c.hushed).toBe(true);
    const hex = c.ownHarmony().main;
    expect(typeof hex).toBe('number');
    const col = gate.mesh.material.uniforms.uHushCol.value;
    /* eslint-disable no-bitwise */
    expect(col.x).toBeCloseTo(((hex >> 16) & 255) / 255, 3);
    expect(col.y).toBeCloseTo(((hex >> 8) & 255) / 255, 3);
    expect(col.z).toBeCloseTo((hex & 255) / 255, 3);
    /* eslint-enable no-bitwise */
    expect(col.x === 1 && col.y === 1 && col.z === 1).toBe(false);
  });
});
