/**
 * The key rule (ruled 2026-12-24): a creature never comes
 * through a gate it is being used to open. Taking a creature that opened a
 * gate closes that gate at the press; putting back what was taken opens it.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import WorldMemory from 'core/WorldMemory';
import Tape from 'core/Tape';
import { WORLD_SCALE } from 'core/constants';

const w1 = (pitch) => ({ pitch, length: '1/1' });
const drone = (pitch, x, z, more = {}) => ({
  type: 'creature',
  position: { x, y: 0, z },
  data: { song: [w1(pitch)], interval: 4, audibleRange: 12, maxSpeed: 0, drone: true, ...more },
});
const chord = (id, x, z, pitches, more = {}) => ({
  type: 'gate',
  id,
  position: { x, y: 0, z },
  facing: 'south',
  song: [pitches.map(w1)],
  mode: 'chord',
  ...more,
});

const FRAMES = [17, 17, 16, 17];
let frameIndex = 0;
async function frame() {
  const ms = FRAMES[frameIndex % FRAMES.length];
  frameIndex += 1;
  await jest.advanceTimersByTimeAsync(ms);
  const dt = ms / 1000;
  gameState.musicalClock.update(dt);
  ctx.processMovement(dt);
  PortalManager.updateAreas(dt);
  PortalManager.update();
  AbsorbManager.update(dt);
}
async function runMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    await frame();
  }
}

const level = (id, entities, playerStart) =>
  PuzzleLoader.validate({
    id,
    name: id,
    difficulty: 1,
    gridSize: 14,
    tempo: 120,
    playerStart,
    entities,
  });
function enter(entities, playerStart = { x: 5, y: 0, z: 7 }) {
  PortalManager.enterWorld(level('keys-room', entities, playerStart));
  return ctx.getGates();
}
const voice = (pitch, area = gameState.activeArea) =>
  area.entities.find(
    (e) => e.type === 'creature' && !e.silenced && e.song.flat()[0].pitch === pitch
  );
/** Stand `dx`,`dz` cells from a place, looking at it */
function standBy(position, dx, dz) {
  gameState.player.position.x = position.x + dx * WORLD_SCALE;
  gameState.player.position.z = position.z + dz * WORLD_SCALE;
  const yaw = Math.atan2(dx, dz);
  gameState.camera.viewCenter = [yaw, 0];
  gameState.camera.mouseOffset = [0, 0];
}
async function press(fn) {
  await frame();
  fn();
}
async function takeAt(creature, dx = 0, dz = 1) {
  standBy(creature.position, dx, dz);
  await frame();
  await press(() => AbsorbManager.absorb());
}

describe('A wrong voice between its notes is no hole', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a timed voice resting on a wrong note keeps a chord gate shut', async () => {
    const [gate] = enter([
      chord('g', 5, 3, ['C3', 'G3']),
      drone('G3', 6, 5),
      { ...drone('C3', 4, 5) },
      drone('D4', 7, 4, { drone: false, interval: 8, song: [{ pitch: 'D4', length: '1/4' }] }),
    ]);
    await runMs(9000);
    expect(gate.isOpen).toBe(false);
    await takeAt(voice('D4'));
    await runMs(2500);
    expect(gate.isOpen).toBe(true);
  });

  it('a wrong drone keeps a timed gate shut between its bars', async () => {
    const song = [
      { pitch: 'C4', length: '1/4' },
      { pitch: 'E4', length: '1/4' },
    ];
    const singer = drone('C4', 4, 5, { drone: false, interval: 4, phase: 1, song });
    const timed = { type: 'gate', id: 'g', position: { x: 5, y: 0, z: 3 }, facing: 'south', song };
    let [gate] = enter([timed, singer]);
    await runMs(5000);
    expect(gate.isOpen).toBe(true);

    [gate] = enter([timed, singer, drone('D3', 7, 4)]);
    await runMs(9000);
    expect(gate.isOpen).toBe(false);
  });
});

describe('Taking a key closes its gate', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('closes at the press, before the pole connects; nothing red; the other keys stay frozen', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3', 'G3']), drone('C3', 4, 5), drone('G3', 6, 5)]);
    await runMs(1500);
    expect(gate.isOpen).toBe(true);
    const flash = jest.spyOn(gate, '_flashMismatch');
    await takeAt(voice('C3'));
    expect(AbsorbManager.busy).toBe(true); // the pole is still on its way
    expect(gate.isOpen).toBe(false);
    await runMs(3000);
    expect(gate.isOpen).toBe(false);
    expect(flash).not.toHaveBeenCalled();
    expect(voice('G3')._frozenBy.has(gate.doorKey())).toBe(true);
  });

  it('put back, it opens again, whatever else has come to sing there', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3', 'G3']), drone('C3', 4, 5), drone('G3', 6, 5)]);
    await runMs(1500);
    await takeAt(voice('C3'));
    await runMs(1500);
    ctx.addCreature({
      position: { x: 8 * WORLD_SCALE, z: 4 * WORLD_SCALE },
      song: [w1('D4')],
      interval: 4,
      audibleRange: 15,
    });
    await runMs(1500);
    expect(gate.isOpen).toBe(false);
    standBy({ x: 4 * WORLD_SCALE, z: 5 * WORLD_SCALE }, 0, 1);
    await press(() => AbsorbManager.release());
    await runMs(2500);
    expect(gate.isOpen).toBe(true);
    // and it is a key again
    await takeAt(voice('C3'));
    expect(gate.isOpen).toBe(false);
  });

  it('a wrong voice the player lets out in its ear since keeps it shut, red, until it is taken', async () => {
    const [gate] = enter([
      chord('g', 5, 3, ['C3', 'G3']),
      drone('C3', 4, 5),
      drone('G3', 6, 5),
      drone('D4', 1, 13, { audibleRange: 9 }),
    ]);
    const shown = jest.spyOn(gate.notationDisplay, 'showHeard');
    const reds = () => shown.mock.calls[shown.mock.calls.length - 1][1].map((n) => n.pitch);
    await runMs(1500);
    expect(gate.isOpen).toBe(true);
    await takeAt(voice('D4'), 0, -1);
    await runMs(1500);
    await takeAt(voice('C3'));
    await runMs(1500);
    expect(gate.isOpen).toBe(false);
    expect(reds()).toEqual([]);

    // the wrong voice, then the key
    gameState.player.activeSlot = 0;
    standBy({ x: 5 * WORLD_SCALE, z: 5 * WORLD_SCALE }, 0, 1);
    await press(() => AbsorbManager.release());
    await runMs(1500);
    expect(reds()).toEqual(['D4']);
    standBy({ x: 3 * WORLD_SCALE, z: 5 * WORLD_SCALE }, 0, 1);
    await press(() => AbsorbManager.release());
    await runMs(2500);
    expect(gate.isOpen).toBe(false);
    expect(reds()).toEqual(['D4']);

    // taken out of the way, nothing keeps it shut
    await takeAt(voice('D4'));
    await runMs(2500);
    expect(gate.isOpen).toBe(true);
  });

  it('two keys taken: both must come back', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3', 'G3']), drone('C3', 4, 5), drone('G3', 6, 5)]);
    await runMs(1500);
    await takeAt(voice('C3'));
    await runMs(1500);
    await takeAt(voice('G3'));
    await runMs(1500);
    expect(gate._missing).toHaveLength(2);
    standBy({ x: 6 * WORLD_SCALE, z: 5 * WORLD_SCALE }, 0, 1);
    await press(() => AbsorbManager.release());
    await runMs(2500);
    expect(gate.isOpen).toBe(false);
  });

  it('put back, it is back when the pole lets go of it, not at the press', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3']), drone('C3', 5, 6, { audibleRange: 16 })]);
    await runMs(1500);
    const at = { ...voice('C3').position };
    await takeAt(voice('C3'));
    await runMs(1500);
    standBy(at, 0, 1);
    await press(() => AbsorbManager.release());
    const back = voice('C3');
    expect(back.held).toBe(true); // it pours out of the pole, and sounds already
    expect(gate.isOpen).toBe(false);
    for (let i = 0; i < 200 && back.held; i += 1) {
      expect(gate.isOpen).toBe(false);
      // eslint-disable-next-line no-await-in-loop
      await frame();
    }
    await frame();
    expect(gate.isOpen).toBe(true);
  });

  it('two missing keys with the same song: with a stray jamming the chord, two singers must be back', async () => {
    const [gate] = enter([
      chord('g', 5, 3, ['C3', 'G3']),
      drone('C3', 3, 5),
      drone('C3', 6, 5),
      drone('G3', 8, 4),
    ]);
    await runMs(1500);
    const twins = gameState.activeArea.entities.filter(
      (e) => e.type === 'creature' && e.song.flat()[0].pitch === 'C3'
    );
    const places = twins.map((c) => ({ ...c.position }));
    // the stray first: without it the other twin completes the chord afresh as soon as one is taken
    ctx.addCreature({
      position: { x: 8 * WORLD_SCALE, z: 2 * WORLD_SCALE },
      song: [w1('D4')],
      interval: 4,
      audibleRange: 15,
    });
    await runMs(500);
    for (const c of twins) {
      // eslint-disable-next-line no-await-in-loop
      await takeAt(c);
      // eslint-disable-next-line no-await-in-loop
      await runMs(1500);
    }
    expect(gate._missing).toHaveLength(2);
    expect(gate._missing[0]).toBe(gate._missing[1]);
    const putBack = async (at) => {
      gameState.player.activeSlot = 0;
      standBy(at, 0, 1);
      await press(() => AbsorbManager.release());
      await runMs(2500);
    };
    await putBack(places[0]);
    expect(gate.isOpen).toBe(false);
    await putBack(places[1]);
    expect(gate.isOpen).toBe(true);
  });

  it('it looks shut from the frame of the press: its slab stands under the flash', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3']), drone('C3', 5, 6, { audibleRange: 16 })]);
    await runMs(1500);
    const { uniforms } = gate.mesh.material;
    expect(uniforms.uOpacity.value).toBe(0);
    await takeAt(voice('C3'));
    expect(gate.isOpen).toBe(false);
    expect(uniforms.uHush.value).toBe(1);
    expect(uniforms.uOpacity.value).toBe(1);
    expect(gate.mesh.material.visible).toBe(true);
    // the flash thins the shell of an OPEN gate only (uOpacity 0)
    expect(gate.mesh.material.fragmentShader).toContain(
      'uOpacity > 0.0 ? alpha : alpha * (1.0 - uHush)'
    );
  });

  it('a creature let out by an OPEN gate is no key of it: taking it closes nothing', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3']), drone('C3', 4, 5)]);
    await runMs(1500);
    ctx.addCreature({
      position: { x: 7 * WORLD_SCALE, z: 5 * WORLD_SCALE },
      song: [w1('D4')],
      interval: 4,
    });
    await runMs(500);
    await takeAt(voice('D4'));
    await runMs(1000);
    expect(gate.isOpen).toBe(true);
  });

  it('a creature that keys two gates closes both', async () => {
    const [a, b] = enter([chord('a', 3, 3, ['C3']), chord('b', 7, 3, ['C3']), drone('C3', 5, 4)]);
    await runMs(1500);
    expect([a.isOpen, b.isOpen]).toEqual([true, true]);
    await takeAt(voice('C3'));
    expect([a.isOpen, b.isOpen]).toEqual([false, false]);
  });

  it('a double of the voice taken keeps the song going: closed, then open again on its own', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3']), drone('C3', 4, 5), drone('C3', 7, 4)]);
    await runMs(1500);
    const first = gameState.activeArea.entities.find(
      (e) => e.type === 'creature' && e.position.x < 5 * WORLD_SCALE
    );
    await takeAt(first);
    expect(gate.isOpen).toBe(false);
    await runMs(2500);
    expect(gate.isOpen).toBe(true);
    expect(first._frozenBy.size).toBe(0);
  });

  it('pressing R and walking into the gate at once: it is already solid', async () => {
    const [gate] = enter([chord('g', 5, 3, ['C3']), drone('C3', 5, 6, { audibleRange: 16 })]);
    await runMs(1500);
    // just outside the gate's face, the key behind: turn to it, take it, turn back and walk in
    gameState.player.position.x = 5 * WORLD_SCALE;
    gameState.player.position.z = 4 * WORLD_SCALE;
    gameState.camera.viewCenter = [Math.PI, 0];
    await frame();
    await press(() => AbsorbManager.absorb());
    expect(AbsorbManager.busy).toBe(true);
    gameState.camera.viewCenter = [0, 0];
    ctx.holdKey('w');
    await runMs(1500);
    ctx.releaseKey('w');
    expect(gate.isOpen).toBe(false);
    expect(gameState.player.position.z).toBeGreaterThan(3.5 * WORLD_SCALE);
  });
});

describe('A timed gate and a key taken LATE in its song (it judges notes already heard)', () => {
  // the gate judges notes already heard, at their written length: taking the singer in the last note must still count
  const half = (pitch) => ({ pitch, length: '1/2' });
  const timed = (song, more = {}) => ({
    type: 'gate',
    id: 'g',
    position: { x: 5, y: 0, z: 3 },
    facing: 'south',
    song,
    ...more,
  });
  const singer = (song, x, z, more = {}) => ({
    type: 'creature',
    position: { x, y: 0, z },
    data: { song, interval: 4, audibleRange: 14, maxSpeed: 0, ...more },
  });
  const TWO = [half('C4'), half('D4')]; // 4 beats, 2000 ms
  const DUET = {
    voices: [
      { id: 'a', clef: 'treble', notes: TWO },
      { id: 'b', clef: 'treble', notes: [half('E4'), half('F4')] },
    ],
  };
  const red = (gate) => jest.spyOn(gate, '_flashMismatch');
  const beat = () => gameState.musicalClock.getCurrentBeat();
  const toBeat = async (b) => {
    while (beat() < b) await frame();
  }; // eslint-disable-line no-await-in-loop
  /** when the gate would open, untouched */
  async function openingBeat(entities) {
    const [gate] = enter(entities);
    const from = beat();
    while (!gate.isOpen && beat() < from + 14) await frame(); // eslint-disable-line no-await-in-loop
    expect(gate.isOpen).toBe(true);
    const at = beat() - from;
    PortalManager.reset();
    return at;
  }
  /** R at the singer of `pitch`, `before` beats before the opening; the gate, watched for `ms` after */
  async function late(entities, pitch, before, ms = 6000) {
    const at = await openingBeat(entities);
    const [gate] = enter(entities);
    const flash = red(gate);
    const from = beat();
    const key = voice(pitch);
    standBy(key.position, 0, 1);
    await toBeat(from + at - before);
    expect(AbsorbManager.absorb()).toBe(true); // (at 0.03 it may have opened this very frame)
    if (pitch !== 'G4') expect(gate.isOpen).toBe(false);
    let opened = null;
    const end = Date.now() + ms;
    // eslint-disable-next-line no-await-in-loop
    while (Date.now() < end) {
      await frame();
      if (gate.isOpen && opened === null) opened = beat() - from - at;
    }
    return { gate, flash, opened };
  }

  it.each([3.5, 2.5, 1.9, 1, 0.5, 0.3, 0.1, 0.03])(
    'its only singer taken %s beats before it would open: it stays shut, nothing red',
    async (before) => {
      const { gate, flash, opened } = await late([timed(TWO), singer(TWO, 4, 5)], 'C4', before);
      expect(opened).toBe(null);
      expect(flash).not.toHaveBeenCalled();
      // put back, it opens on its song
      await press(() => AbsorbManager.release());
      await runMs(5000);
      expect(gate.isOpen).toBe(true);
      expect(flash).not.toHaveBeenCalled();
    }
  );

  it.each([1.9, 0.5, 0.1])(
    'one of two singers taken %s beats before: shut, nothing red',
    async (before) => {
      const { opened, flash } = await late(
        [timed(DUET), singer(TWO, 4, 5), singer(DUET.voices[1].notes, 7, 5)],
        'E4',
        before
      );
      expect(opened).toBe(null);
      expect(flash).not.toHaveBeenCalled();
    }
  );

  it.each([0.9, 0.5, 0.2, 0.05])(
    'a CHORD gate: a drone taken %s beats before it would open: shut, nothing red',
    async (before) => {
      const { opened, flash } = await late(
        [chord('g', 5, 3, ['C3', 'G3']), drone('C3', 4, 5), drone('G3', 6, 5)],
        'C3',
        before
      );
      expect(opened).toBe(null);
      expect(flash).not.toHaveBeenCalled();
    }
  );

  it.each([1.5, 0.3])(
    'a bystander taken %s beats before: the song it had no part in opens the gate on time',
    async (before) => {
      // it sings once, before the song begins, and rests: its note is outside the take
      const all = [
        timed(TWO),
        singer(TWO, 4, 5, { interval: 8, firstSingBeat: 4 }),
        singer([half('G4')], 7, 5, { interval: 64, firstSingBeat: 0 }),
      ];
      const { opened, gate } = await late(all, 'G4', before, 2500);
      expect(Math.abs(opened)).toBeLessThan(0.1);
      expect(gate.isOpen).toBe(true);
    }
  );

  it('a wrong voice taken: the take it fell in stays spoilt, the next loop opens the gate, nothing red', async () => {
    const [gate] = enter([
      timed(TWO),
      singer(TWO, 4, 5, { interval: 4, firstSingBeat: 4 }),
      singer([half('G4')], 7, 5, { interval: 64, firstSingBeat: 5 }),
    ]);
    standBy(voice('G4').position, 0, 1);
    await toBeat(5.05);
    const flash = red(gate);
    expect(AbsorbManager.absorb()).toBe(true);
    await toBeat(9.5);
    expect(gate.isOpen).toBe(false);
    await toBeat(12.5);
    expect(gate.isOpen).toBe(true);
    expect(flash).not.toHaveBeenCalled();
  });

  it('a singer out of its ear before the song ends is its key all the same: taken, the gate closes', async () => {
    const [gate] = enter([timed(TWO), singer(TWO, 5, 6)]);
    const c = voice('C4');
    while (gate.capturedNotes.length < 2) await frame(); // eslint-disable-line no-await-in-loop
    c.position.z = 13 * WORLD_SCALE; // (pushed: beyond its 14 of the gate)
    await runMs(1500);
    expect(gate.isOpen).toBe(true);
    await takeAt(c, 0, -1);
    expect(gate.isOpen).toBe(false);
    await runMs(3000);
    expect(gate.isOpen).toBe(false);
  });

  it('a singer gone with its area before the song ends opens nothing', async () => {
    const [gate] = enter([timed(TWO), singer(TWO, 5, 6)]);
    while (gate.capturedNotes.length < 2) await frame(); // eslint-disable-line no-await-in-loop
    const c = voice('C4');
    c.area.entityManager.remove(c.id);
    await runMs(4000);
    expect(gate.isOpen).toBe(false);
  });

  it('R refused (a full pole) takes nothing from the gate: it opens on time', async () => {
    const at = await openingBeat([timed(TWO), singer(TWO, 4, 5)]);
    const [gate] = enter([timed(TWO), singer(TWO, 4, 5)]);
    const from = beat();
    jest.spyOn(Tape, 'hasRoom').mockReturnValue(false);
    standBy(voice('C4').position, 0, 1);
    await toBeat(from + at - 0.3);
    expect(AbsorbManager.absorb()).toBe(false);
    await toBeat(from + at + 0.1);
    expect(gate.isOpen).toBe(true);
    Tape.hasRoom.mockRestore();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });
});

describe('The key rule at a door (both faces are one door)', () => {
  const link = (p, g) => ({ link: { puzzleId: p, gateId: g } });
  const A = () => ({
    ...level(
      'keys-a',
      [
        chord('d', 5, 2, ['C3', 'A2'], { facing: 'south', ...link('keys-b', 'd') }),
        drone('C3', 5, 5),
      ],
      { x: 5, y: 0, z: 7 }
    ),
  });
  const B = () => ({
    ...level(
      'keys-b',
      [
        chord('d', 5, 10, ['C3', 'A2'], { facing: 'north', ...link('keys-a', 'd') }),
        drone('A2', 6, 8, { audibleRange: 16 }),
      ],
      { x: 5, y: 0, z: 5 }
    ),
  });
  beforeEach(async () => {
    const levels = { 'keys-a': A(), 'keys-b': B() };
    global.fetch = jest.fn((url) => {
      const m = url.match(/([a-z-]+)\.json$/);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(levels[m[1]]))),
      });
    });
    PortalManager.enterWorld(A());
    await jest.runOnlyPendingTimersAsync();
    await runMs(4000);
  });
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });
  const face = (area) => PortalManager.getArea(area).entities.find((e) => e.type === 'gate');

  it('a key on either side: taken, both faces close at the press', async () => {
    expect([face('keys-a').isOpen, face('keys-b').isOpen]).toEqual([true, true]);
    await takeAt(voice('C3'));
    expect([face('keys-a').isOpen, face('keys-b').isOpen]).toEqual([false, false]);
    await runMs(2000);
    expect([face('keys-a').isOpen, face('keys-b').isOpen]).toEqual([false, false]);
  });

  it('the far side key taken from the far side: the player is shut in with it, puts it back and is out', async () => {
    gameState.player.position.x = 5 * WORLD_SCALE;
    gameState.player.position.z = 2 * WORLD_SCALE;
    await runMs(500);
    expect(gameState.activeArea.id).toBe('keys-b');
    const a2 = voice('A2');
    const at = { ...a2.position };
    await takeAt(a2, 0, -1);
    expect(face('keys-b').isOpen).toBe(false);
    await runMs(1500);
    expect(face('keys-a').isOpen).toBe(false);
    standBy(at, 0, -1);
    await press(() => AbsorbManager.release());
    await runMs(2500);
    expect([face('keys-a').isOpen, face('keys-b').isOpen]).toEqual([true, true]);
  });

  it('taken from the door cell itself: it closes round the player, who can step out only on this side', async () => {
    gameState.player.position.x = 5 * WORLD_SCALE;
    gameState.player.position.z = 2 * WORLD_SCALE;
    await runMs(300); // in keys-b now, standing in its face's cell
    expect(gameState.activeArea.id).toBe('keys-b');
    const a2 = voice('A2');
    const { position: p } = gameState.player;
    gameState.camera.viewCenter = [Math.atan2(p.x - a2.position.x, p.z - a2.position.z), 0];
    await frame();
    await press(() => AbsorbManager.absorb());
    expect(face('keys-b').isOpen).toBe(false);
    await runMs(1500);
    expect(gameState.player.inventory.filter(Boolean)).toHaveLength(1);
    expect(gameState.activeArea.id).toBe('keys-b');
    gameState.camera.viewCenter = [0, 0]; // north: out of the cell, into keys-b
    ctx.holdKey('w');
    await runMs(1200);
    ctx.releaseKey('w');
    expect(gameState.player.position.z).toBeLessThan(8.6 * WORLD_SCALE);
    gameState.camera.viewCenter = [Math.PI, 0]; // and back at the door: solid, no crossing
    ctx.holdKey('w');
    await runMs(2500);
    ctx.releaseKey('w');
    expect(gameState.activeArea.id).toBe('keys-b');
    expect(gameState.player.position.z).toBeLessThan(9.2 * WORLD_SCALE);
  });

  it('pruned and rebuilt, a gate remembers which key is missing', async () => {
    await takeAt(voice('C3'));
    await runMs(1500);
    const gate = face('keys-a');
    const state = gate.saveState();
    expect(state).toMatchObject({ isOpen: false, missing: [JSON.stringify([w1('C3')])] });
    const spy = jest.spyOn(gate, 'open');
    gate._missing = [];
    gate.restoreState(state);
    expect(gate._missing).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    WorldMemory.snapshot(PortalManager.getArea('keys-b'));
    WorldMemory.closeGate('keys-b:d', 'x');
    const saved = PortalManager.getArea('keys-b').entities.indexOf(face('keys-b'));
    expect(saved).toBeGreaterThanOrEqual(0);
    const kept = [0, 1, 2]
      .map((i) => WorldMemory.stateOf('keys-b', i))
      .find((s) => s && s.gateId === 'd');
    expect(kept.isOpen).toBe(false);
    expect(kept.missing).toContain('x');
  });
});
