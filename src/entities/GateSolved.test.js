/**
 * A solved gate stays open (DESIGN.md "Solved gates"): an open gate judges
 * nothing (a wrong note beside it shows nothing), a creature let out inside
 * its field sings and is never hushed for moving there, a creature that
 * ENTERS the field falls silent, and the hush reads only the gates of the
 * creature's own area (both faces of a door count; nothing through a seam).
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import Creature from 'entities/Creature';
import { WORLD_SCALE } from 'core/constants';
import portalLiveB from '../__tests__/fixtures/puzzles/portal-live-b.json';

const C4 = { pitch: 'C4', length: '1/4' };
const D4 = { pitch: 'D4', length: '1/4' };
const MS_PER_BEAT = 500; // 120 bpm

function enterRoom() {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'solved-room',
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

function installFetchMock(puzzles) {
  global.fetch = jest.fn((url) => {
    const match = url.match(/^\/puzzles\/([a-zA-Z0-9_-]+)\.json$/);
    const data = match && puzzles[match[1]];
    if (data)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      });
    return Promise.resolve({ ok: false, statusText: 'Not Found' });
  });
}

describe('A solved gate stays open', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a wrong note beside an open gate shows nothing: no flash, no lockout, no close', async () => {
    const gate = enterRoom();
    gate.open();
    const stranger = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 4 * WORLD_SCALE },
      song: [D4],
      interval: 2,
    });
    const flash = jest.spyOn(gate, '_flashMismatch');
    await runBeats(12);
    expect(gate.isOpen).toBe(true);
    expect(flash).not.toHaveBeenCalled();
    expect(gate.lockoutGlow).toBe(0);
    expect(gate._lockoutUntilMs).toBe(0);
    expect(stranger.hushed).toBeFalsy(); // put there, not drifted in: it sings
  });

  it('a creature in an open gate field moves about in it unhushed; one that enters the field is hushed at its edge', async () => {
    const gate = enterRoom();
    gate.open();
    // inside the field (10 units from the gate at range 15): moving about in it is not an entry
    const inside = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 6.3 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    await frame();
    inside.push(0.5, 0.3);
    await frame();
    expect(inside.hushed).toBeFalsy();
    // outside it (18 units), pushed in: hushed, and back at the edge it came from
    const outside = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    await frame();
    const z0 = outside.position.z;
    outside.push(0, -4);
    expect(outside.hushed).toBe(true);
    expect(outside.position.z).toBeGreaterThan(z0 - 4);
    expect(gate.isOpen).toBe(true);
  });

  it('the hush reads only the gates of the creature own area: a door face does, a gate heard through the seam does not', async () => {
    // area B gets a plain gate a few units inside its door: through the open door it would hear a
    // creature in area A at (distance to door-a) + 6.7 units, well within the creature's range 15
    const liveB = JSON.parse(JSON.stringify(portalLiveB));
    liveB.entities.push({ type: 'gate', id: 'far-b', position: { x: 3, y: 0, z: 6 }, song: [C4] });
    installFetchMock({ 'portal-live-b': liveB });
    ctx.loadPuzzle('portal-live-a');
    await jest.runAllTimersAsync();
    const [doorA] = ctx.getGates(); // (5,2) -> world (15, 6)
    const areaB = PortalManager.getArea('portal-live-b');
    const farB = areaB.entities.find((e) => e.type === 'gate' && e.gateId === 'far-b');
    const doorB = areaB.entities.find((e) => e.type === 'gate' && e.gateId === 'door-b');
    doorA.earRange = 4; // door-a's own field: 4 units
    doorA.open();
    farB.open();
    await frame();
    expect(doorB.isOpen).toBe(true); // one door, two faces
    const mover = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 4 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    await frame();
    // 6 -> 5 units from door-a: outside its field; far-b (open) would hear it only through the seam
    mover.push(0, -1);
    await frame();
    expect(mover.hushed).toBeFalsy();
    const flash = jest.spyOn(doorA, 'flashHush');
    // 5 -> 3 units: into door-a's field (its own area's face of the door): hushed by the door
    mover.push(0, -2);
    expect(mover.hushed).toBe(true);
    expect(flash).toHaveBeenCalledTimes(1);
  });
  it('a creature placed where TWO open gates hear it is hushed by neither (hush only on entry)', async () => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'two-gates',
        name: 'Two gates',
        difficulty: 1,
        gridSize: 12,
        tempo: 120,
        playerStart: { x: 10, y: 0, z: 10 },
        entities: [
          { type: 'gate', id: 'a', position: { x: 4, y: 0, z: 3 }, song: [C4] },
          { type: 'gate', id: 'b', position: { x: 6, y: 0, z: 3 }, song: [C4] },
        ],
      })
    );
    const [a, b] = ctx.getGates();
    a.open();
    b.open();
    await frame();
    // within range 15 of both gates (about 3.2 units from each)
    const placed = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 4 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    await runBeats(4);
    expect(placed.hushed).toBeFalsy();
    // one woken out of the pole there (a release): the same
    const released = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 3.6 * WORLD_SCALE },
      song: [D4],
      interval: 64,
      dormant: true,
    });
    await frame();
    released.wake();
    await runBeats(4);
    expect(released.hushed).toBeFalsy();
    // and a real entry still hushes: from outside both fields, pushed in
    const outside = ctx.addCreature({
      position: { x: 8 * WORLD_SCALE, z: 8.5 * WORLD_SCALE },
      song: [D4],
      interval: 64,
    });
    await frame();
    outside.push(0, -4); // 17.5 -> 13.9 units from gate b (world units)
    expect(outside.hushed).toBe(true);
  });

  it('a release is not a drift: one let out just outside an open field that drifts in during its first song is never hushed; a later entry is', async () => {
    const gate = enterRoom(); // gate at world (15, 9); a creature's field: its range, 15
    gate.open();
    await frame();
    const song = [C4, D4, C4, D4, C4, D4, C4, D4]; // 8 beats: the release's grace
    const now = gameState.musicalClock.getCurrentBeat();
    // built as AbsorbManager.release builds one (dormant, its first sing beat), then woken
    const released = new Creature(
      { x: 15, y: 0, z: 9 + 15.3 },
      {
        song,
        interval: 64,
        audibleRange: 15,
        dormant: true,
        firstSingBeat: Math.ceil(now),
      }
    );
    gameState.activeArea.entityManager.add(released);
    await frame();
    released.wake();
    expect(released.held).toBe(false);
    // it drifts in (0.6 units) while its first song sings: no entry
    released.velocity.z = -3;
    released.maxSpeed = 3;
    for (
      let i = 0;
      i < 400 && Math.hypot(released.position.x - 15, released.position.z - 9) > 14.7;
      i += 1
    ) {
      // eslint-disable-next-line no-await-in-loop
      await frame();
      released.velocity.z = -3;
    }
    released.velocity.z = 0;
    expect(Math.hypot(released.position.x - 15, released.position.z - 9)).toBeLessThan(15);
    expect(released.hushed).toBeFalsy();
    await runBeats(12); // past the grace: inside the field already, never an entry
    expect(released.hushed).toBeFalsy();
    // out of the field and back in, after the grace: an entry (hushed at the edge)
    released.push(0, 2);
    await frame();
    released.velocity.z = -3;
    for (let i = 0; i < 400 && !released.hushed; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await frame();
      released.velocity.z = -3;
    }
    expect(released.hushed).toBe(true);
    expect(gate.isOpen).toBe(true);
  });
});
