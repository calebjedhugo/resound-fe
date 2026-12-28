/** @jest-environment jsdom */
/**
 * The notes a shut gate has right so far turn green on its staff, and only
 * those (DESIGN.md "Right notes turn green").
 */
import * as THREE from 'three';
import { NotationRenderer } from 'resound-notation/NotationRenderer';
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import { WORLD_SCALE } from 'core/constants';
import { midiToPitch } from 'core/pitch';
import { placeOfBeat, readHeads, readStaves, readTimeline, writeWrongNote } from 'ui/noteLights';
import { renderPass, updateMatrixWorld } from '../__tests__/helpers/drawList';

const quarter = (pitch) => ({ pitch, length: '1/4' });
const MS_PER_BEAT = 500; // 120 bpm

// jsdom loads no images and has no 2D canvas: those browser APIs are stood in for
const savedImage = global.Image;
const context = () => {
  const draw = { clearRect() {}, drawImage() {}, save() {}, restore() {}, scale() {} };
  return { ...draw, translate() {}, fill() {}, stroke() {} };
};
beforeEach(() => {
  global.Image = class {
    set src(url) {
      this.onload();
    }
  };
  global.Path2D = class {
    addPath() {}

    rect() {}
  };
  global.DOMMatrix = class {};
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(context);
  URL.createObjectURL = () => 'blob:staff';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  PortalManager.reset();
  jest.restoreAllMocks();
  global.Image = savedImage;
  delete global.Path2D;
  delete global.DOMMatrix;
  delete URL.createObjectURL;
  delete URL.revokeObjectURL;
});

function enter(gates) {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'green-room',
      name: 'Green room',
      difficulty: 1,
      gridSize: 12,
      tempo: 120,
      playerStart: { x: 10, y: 0, z: 10 },
      entities: gates.map((gate, i) => ({
        type: 'gate',
        position: { x: 3 + 3 * i, y: 0, z: 3 },
        ...gate,
      })),
    })
  );
  return ctx.getGates();
}

async function runBeats(beats) {
  const end = Date.now() + beats * MS_PER_BEAT;
  while (Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    await jest.advanceTimersByTimeAsync(17);
    gameState.musicalClock.update(0.017);
    PortalManager.updateAreas(0.017);
    PortalManager.update();
    AbsorbManager.update(0.017);
  }
}

/** The notes shown green on a gate's staff, in the order they are written. */
function greenOn(gate) {
  const { _right } = gate.notationDisplay;
  if (!_right || !_right.layer.meshes[0].visible) return [];
  const { array } = _right.layer.geometry.attributes.color;
  return _right.heads.filter((_, i) => array[i * 16 + 3] > 0.5).map((h) => midiToPitch(h.midi));
}

const beside = (gate) => ({ x: gate.position.x, z: gate.position.z + WORLD_SCALE });
const hold = (gate, pitch) =>
  ctx.addCreature({
    position: beside(gate),
    song: [{ pitch, length: '1/1' }],
    interval: 4,
    drone: true,
    maxSpeed: 0,
  });

/** What is written in red on a gate's staff: the wrong notes' pitches. */
function redOn(gate) {
  const { _wrong } = gate.notationDisplay;
  if (!_wrong || !_wrong.layer.meshes[0].visible) return [];
  const shown = _wrong.slots.filter((slot) => slot && slot.level > 0.5);
  return shown.map(({ key }) => midiToPitch(Number(key.split('|')[1])));
}

describe('Right notes turn green', () => {
  const CHORD = { mode: 'chord', song: [['C4', 'E4', 'G4'].map(quarter)] };

  it('a chord gate lights each of its notes while it hears it, and lets it go dark after', async () => {
    const [gate] = enter([CHORD]);
    await runBeats(1);
    expect(greenOn(gate)).toEqual([]);

    const e = hold(gate, 'E4');
    await runBeats(2);
    expect(greenOn(gate)).toEqual(['E4']);
    hold(gate, 'C4');
    await runBeats(2);
    expect(greenOn(gate)).toEqual(['C4', 'E4']);
    expect(gate.isOpen).toBe(false);

    e.hold(); // taken by the pole
    await runBeats(2);
    expect(greenOn(gate)).toEqual(['C4']);
  });

  it('a wrong note turns nothing green, and leaves the right ones so', async () => {
    const [gate] = enter([CHORD]);
    hold(gate, 'C4');
    hold(gate, 'F#4');
    await runBeats(2);
    expect(greenOn(gate)).toEqual(['C4']);
  });

  it('a timed gate lights its notes one by one as they are sung, all of them once it opens', async () => {
    const [gate] = enter([{ song: ['C4', 'D4', 'C4', 'E4'].map(quarter) }]);
    ctx.addCreature({
      position: beside(gate),
      song: ['C4', 'D4', 'C4', 'E4'].map(quarter),
      interval: 16,
      maxSpeed: 0,
    });
    const steps = [];
    for (let i = 0; i < 80 && !gate.isOpen; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.1);
      const now = greenOn(gate).join(' ');
      if (steps[steps.length - 1] !== now) steps.push(now);
    }
    await runBeats(1);
    expect(gate.isOpen).toBe(true);
    // (the second C4 stays dark until its own turn)
    expect(steps.filter(Boolean)).toEqual(['C4', 'C4 D4', 'C4 D4 C4', 'C4 D4 C4 E4']);
    expect(greenOn(gate)).toEqual(['C4', 'D4', 'C4', 'E4']);
  });

  /** A singer of `song` beside the gate, from the next beat on. */
  const sings = (gate, song, interval) =>
    ctx.addCreature({ position: beside(gate), song, interval, maxSpeed: 0 });
  const rest = (length) => ({ length });
  /** Every set of green notes seen over `beats`. */
  async function greensOver(gate, beats) {
    const seen = new Set();
    for (let i = 0; i < beats * 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.1);
      seen.add(greenOn(gate).join(' '));
    }
    return [...seen];
  }
  const LINE = ['C4', 'D4', 'E4', 'F4'].map(quarter);
  const DUET = {
    song: { voices: [{ notes: LINE }, { notes: [{ pitch: 'C3', length: '1/1' }] }] },
  };

  it("one voice of a timed gate's two stays green, pass after pass, while the other is missing", async () => {
    const [gate] = enter([DUET]);
    const line = sings(gate, LINE, 4);
    await runBeats(6);
    expect(await greensOver(gate, 12)).toEqual(['C4 D4 E4 F4']);
    expect(gate.isOpen).toBe(false);

    // (let out on the beat the song begins)
    sings(gate, [{ pitch: 'C3', length: '1/1' }], 4).nextSingBeat = line.nextSingBeat;
    await runBeats(10);
    expect(gate.isOpen).toBe(true);
  });

  it('and through a wrong note, which stays red', async () => {
    const [gate] = enter([DUET]);
    sings(gate, LINE, 4);
    sings(gate, [rest('1/4'), rest('1/4'), quarter('A4')], 4);
    await runBeats(9);
    expect(await greensOver(gate, 8)).toEqual(['C4 D4 E4 F4']);
    expect(redOn(gate)).toEqual(['A4']);
    expect(gate.isOpen).toBe(false);
  });

  it("the pole takes a singer: its notes go dark at once, the others' stay", async () => {
    const [gate] = enter([DUET]);
    const line = sings(gate, LINE, 4);
    const wrong = sings(gate, [rest('1/4'), rest('1/4'), quarter('A4')], 4);
    await runBeats(9);
    wrong.hold();
    await runBeats(1);
    expect(redOn(gate)).toEqual([]);
    expect(greenOn(gate)).toEqual(['C4', 'D4', 'E4', 'F4']);
    line.hold();
    await runBeats(1);
    expect(greenOn(gate)).toEqual([]);
  });

  it('a voice that rests between its songs stays green through the rest', async () => {
    const [gate] = enter([DUET]);
    sings(gate, LINE, 16);
    await runBeats(6);
    expect(await greensOver(gate, 9)).toEqual(['C4 D4 E4 F4']);
  });

  it('a key taken: the voices left are green still', async () => {
    const [gate] = enter([DUET]);
    sings(gate, LINE, 4);
    const low = sings(gate, [{ pitch: 'C3', length: '1/1' }], 4);
    await runBeats(12);
    expect(gate.isOpen).toBe(true);
    const Gate = gate.constructor;
    low.reachedFor = true;
    Gate.keyTaken(low);
    low.hold();
    await runBeats(1);
    expect(gate.isOpen).toBe(false);
    expect(greenOn(gate)).toEqual(['C4', 'D4', 'E4', 'F4']);
  });

  /** The beat of the song a gate's bar stands on (null: none shown). */
  function barBeat(gate) {
    const bar = gate.notationDisplay._bar;
    if (!bar || bar.level < 0.5) return null;
    const { stops } = bar.timeline[0];
    const i = Math.max(
      1,
      stops.findIndex((stop) => stop.x > bar.at.x)
    );
    const [a, b] = [stops[i - 1], stops[i]];
    return a.beat + ((bar.at.x - a.x) / (b.x - a.x)) * (b.beat - a.beat);
  }

  it('a bar moves over a timed gate with its song, from wherever that begins', async () => {
    const [gate] = enter([DUET]);
    await runBeats(2.5);
    expect(barBeat(gate)).toBe(null);
    const line = sings(gate, LINE, 4);
    const start = line.nextSingBeat;
    await runBeats(5);
    for (let i = 0; i < 16; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.5);
      const due = (gameState.musicalClock.getCurrentBeat() - start) % 4;
      const off = Math.abs(barBeat(gate) - due);
      expect(Math.min(off, 4 - off)).toBeLessThan(0.1);
    }
    line.hold();
    await runBeats(2);
    expect(barBeat(gate)).toBe(null);
  });

  it('no bar over a chord gate, one that hears nothing of its song, or one that is open', async () => {
    const [chord, timed] = enter([CHORD, { ...DUET, earRange: 1.5 * WORLD_SCALE }]);
    hold(chord, 'C4');
    await runBeats(2);
    expect(barBeat(chord)).toBe(null);
    sings(timed, [quarter('B5')], 4);
    await runBeats(6);
    expect(barBeat(timed)).toBe(null);
    timed.open();
    await runBeats(2);
    expect(barBeat(timed)).toBe(null);
  });

  it('a gate that shares its staff with another lights only its own', async () => {
    const [near, far] = enter([CHORD, { ...CHORD, position: { x: 10, y: 0, z: 10 }, earRange: 3 }]);
    hold(near, 'G4');
    await runBeats(2);
    expect(greenOn(near)).toEqual(['G4']);
    expect(greenOn(far)).toEqual([]);
  });

  it('a gate solved stays green until it shuts; a face that is always open never lights', async () => {
    const [gate, open] = enter([CHORD, { ...CHORD, alwaysOpen: true }]);
    gate.open();
    await runBeats(1);
    expect(greenOn(gate)).toEqual(['C4', 'E4', 'G4']);
    expect(greenOn(open)).toEqual([]);
    gate.close();
    await runBeats(2);
    expect(greenOn(gate)).toEqual([]);
  });

  it('a staff seen from behind draws no green either', async () => {
    const [gate] = enter([CHORD]);
    hold(gate, 'C4');
    await runBeats(2);
    const scene = new THREE.Scene();
    scene.add(gate.mesh);
    updateMatrixWorld(scene);
    const { x, z } = gate.position;
    const eye = { position: new THREE.Vector3(x, 1.8, z + 10) };
    renderPass(scene, eye); // the first pass hooks the scene
    const drawn = renderPass(scene, eye).map((d) => d.object || d);
    const lights = gate.notationDisplay._right.layer.meshes;
    expect(lights.map((mesh) => drawn.includes(mesh))).toEqual([true, false, false, false]);
  });
});

describe('Wrong notes show in red', () => {
  const CHORD = { mode: 'chord', song: [['C4', 'E4', 'G4'].map(quarter)] };

  it('a chord gate shows each wrong note while it hears it, beside the right ones', async () => {
    const [gate] = enter([CHORD]);
    hold(gate, 'C4');
    const wrong = hold(gate, 'F#4');
    hold(gate, 'A2');
    await runBeats(2);
    expect(greenOn(gate)).toEqual(['C4']);
    expect(redOn(gate).sort()).toEqual(['A2', 'F#4']);

    wrong.hold(); // taken by the pole
    await runBeats(2);
    expect(redOn(gate)).toEqual(['A2']);
  });

  it('all green and still shut: the red note says why', async () => {
    const [gate] = enter([CHORD]);
    ['C4', 'E4', 'G4', 'B4'].forEach((pitch) => hold(gate, pitch));
    await runBeats(4);
    expect(gate.isOpen).toBe(false);
    expect(greenOn(gate)).toEqual(['C4', 'E4', 'G4']);
    expect(redOn(gate)).toEqual(['B4']);
  });

  it('a gate shut for want of its key calls nothing wrong: the key put back opens it', async () => {
    const [gate] = enter([CHORD]);
    hold(gate, 'C4');
    hold(gate, 'E4');
    const key = hold(gate, 'G4');
    await runBeats(4);
    expect(gate.isOpen).toBe(true);
    key.reachedFor = true;
    hold(gate, 'C#2'); // a stranger, come since it opened
    gate.constructor.keyTaken(key);
    const reds = new Set();
    // The pole is on its way: the key sings until it gets there
    for (let i = 0; i < 20; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.05);
      reds.add(`${redOn(gate)} ${gate._mismatchFlashUntil}`);
    }
    expect([greenOn(gate).length, gate.isOpen]).toEqual([3, false]);
    key.hold();
    for (let i = 0; i < 30; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.1);
      reds.add(`${redOn(gate)} ${gate._mismatchFlashUntil}`);
    }
    expect([...reds]).toEqual([' null']);
    expect(greenOn(gate)).toEqual(['C4', 'E4']);

    // Pouring out of the pole it sings already, and opens nothing yet
    const back = hold(gate, 'G4');
    back.held = true;
    reds.clear();
    for (let i = 0; i < 40; i += 1) {
      if (i === 20) back.wake();
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.05);
      const { _wrong: ink } = gate.notationDisplay;
      const level = ink ? Math.max(0, ...ink.slots.map((slot) => (slot ? slot.level : 0))) : 0;
      reds.add(`${level} ${gate._mismatchFlashUntil}`);
      if (i === 19) expect([greenOn(gate).length, gate.isOpen]).toEqual([3, false]);
    }
    expect([...reds]).toEqual(['0 null']);
    expect(gate.isOpen).toBe(true);
  });

  it('shut for want of its key, with another voice on that note: what is wrong shows', async () => {
    const [gate] = enter([CHORD]);
    ['C4', 'E4'].forEach((pitch) => hold(gate, pitch));
    const key = hold(gate, 'G4');
    await runBeats(4);
    key.reachedFor = true;
    gate.constructor.keyTaken(key);
    key.hold();
    hold(gate, 'C#2');
    ctx.addCreature({
      position: beside(gate),
      song: [
        { pitch: 'G4', length: '1/1' },
        { pitch: 'G4', length: '1/1' },
      ],
      interval: 8,
      maxSpeed: 0,
    });
    await runBeats(6);
    expect(gate.isOpen).toBe(false);
    expect(redOn(gate)).toEqual(['C#2']);
  });

  /** What a timed gate shows in red, and where, as `song` is sung to it once. */
  async function sungTo(target, song) {
    const [gate] = enter([{ song: target }]);
    const singer = ctx.addCreature({ position: beside(gate), song, interval: 64, maxSpeed: 0 });
    const shown = [];
    for (let i = 0; i < 90; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.1);
      const wrong = gate.notationDisplay._wrong;
      if (wrong && redOn(gate).length > 0) shown.push(...wrong.slots.filter(Boolean));
    }
    singer.hold();
    await runBeats(1);
    expect(redOn(gate)).toEqual([]); // gone with its singer
    return [...new Set(shown.map(({ key }) => key))];
  }
  const TARGET = ['C4', 'D4', 'E4', 'F4'].map(quarter);

  it('a timed gate shows the wrong note where the right one was due', async () => {
    expect(await sungTo(TARGET, ['C4', 'D4', 'A4'].map(quarter))).toEqual(['2|69']);
  });

  it('a right pitch held too long is wrong in its own place', async () => {
    const song = [quarter('C4'), { pitch: 'D4', length: '1/2' }];
    expect(await sungTo(TARGET, song)).toEqual(['1|62']);
  });

  it('a song that stops short shows no wrong note: none was sung', async () => {
    expect(await sungTo(TARGET, ['C4', 'D4'].map(quarter))).toEqual([]);
  });

  it('a stranger in a chord is the only note of it blamed', async () => {
    const target = [quarter('C4'), ['C4', 'E4', 'G4'].map(quarter)];
    const song = [quarter('C4'), ['C4', 'E4', 'A4'].map(quarter)];
    expect(await sungTo(target, song)).toEqual(['1|69']);
  });

  it('a chord with a member missing blames none of those that came', async () => {
    const target = [['C4', 'E4', 'G4'].map(quarter), quarter('C4')];
    expect(await sungTo(target, [['C4', 'E4'].map(quarter)])).toEqual([]);
  });
});

describe('Where a wrong note is written', () => {
  const engraved = (notes, keySignature = 'C', more = []) => {
    const voices = [{ id: 'a', clef: 'treble', notes }, ...more];
    const input = { timeSignature: [4, 4], keySignature, voices };
    const container = document.createElement('div');
    const svg = new NotationRenderer({ container, width: 900 }).render(input);
    const viewBox = svg.getAttribute('viewBox').split(/\s+/).map(Number);
    const timeline = readTimeline(svg, input.timeSignature);
    return { heads: readHeads(svg, input), ...readStaves(svg), viewBox, timeline };
  };
  const cellsOf = ({ quads }) => quads.map(({ cell }) => cell);
  const whole = (pitch) => ({ pitch, length: '1/1' });
  const chord = [['C#4', 'E4', 'G#4'].map(whole)];

  it("at its own height, in the due note's column, with its ledger lines", () => {
    const staff = engraved(chord, 'E');
    const [e4] = staff.heads.filter((h) => h.midi === 64);
    const { quads } = writeWrongNote({ pitch: 'A3', beat: 0 }, staff, 'E');
    // A3 is four steps (10 units each) under E4: two ledger lines
    expect(quads[0]).toEqual({ cell: 'wrong-whole', x: expect.any(Number), y: e4.y + 40 });
    expect(quads.slice(1).map(({ cell }) => cell)).toEqual(['ledger', 'ledger']);
  });

  it('a note of the key needs no accidental; one outside it, or on a line already taken, does', () => {
    const staff = engraved(chord, 'E');
    const write = (pitch) => cellsOf(writeWrongNote({ pitch, beat: 0 }, staff, 'E'));
    expect(write('D#5')).toEqual(['wrong-whole']);
    expect(write('D5')).toEqual(['wrong-whole', 'natural']);
    expect(write('Bb4')).toEqual(['wrong-whole', 'flat']);
    expect(write('G4')).toEqual(['wrong-whole', 'natural']); // on the G#'s line
  });

  it('it never lies on a note of the song, nor on another wrong one', () => {
    const staff = engraved(chord, 'E');
    const others = [];
    for (const pitch of ['F#4', 'G4', 'D#4', 'A4', 'F4']) {
      const { quads, boxes } = writeWrongNote({ pitch, beat: 0 }, staff, 'E', others);
      const near = [...staff.heads, ...others].filter(
        (o) => Math.abs(o.x - quads[0].x) < 20 && Math.abs(o.y - quads[0].y) < 18
      );
      expect(near).toEqual([]);
      others.push(...boxes);
    }
  });

  it('it goes on the staff nearest its pitch', () => {
    const bass = { id: 'b', clef: 'bass', notes: [whole('C3')] };
    const staff = engraved([whole('G4')], 'C', [bass]);
    const [c3] = staff.heads.filter((h) => h.midi === 48);
    const { quads } = writeWrongNote({ pitch: 'A2', beat: 0 }, staff, 'C');
    expect(quads).toEqual([{ cell: 'wrong-whole', x: c3.x, y: c3.y + 20 }]);
  });
});

describe('Where a beat stands', () => {
  const timelineOf = (notes, timeSignature, width) =>
    readTimeline(
      new NotationRenderer({ container: document.createElement('div'), width }).render({
        timeSignature,
        keySignature: 'C',
        voices: [{ id: 'a', clef: 'treble', notes }],
      }),
      timeSignature
    );

  it('on its note, and between two in proportion', () => {
    const timeline = timelineOf(['C4', 'D4', 'E4', 'F4'].map(quarter), [4, 4], 900);
    const [first, second] = timeline[0].stops;
    expect(placeOfBeat(timeline, 0).x).toBe(first.x);
    expect(placeOfBeat(timeline, 0.5).x).toBeCloseTo((first.x + second.x) / 2);
    expect(placeOfBeat(timeline, 4)).toBe(null);
  });

  it('to the end of its line, where two voices share a staff', () => {
    const input = {
      timeSignature: [4, 4],
      keySignature: 'C',
      voices: [
        { id: 'a', clef: 'treble', staff: 'upper', notes: ['E5', 'F5', 'G5', 'A5'].map(quarter) },
        { id: 'b', clef: 'treble', staff: 'upper', notes: [{ pitch: 'C4', length: '1/1' }] },
      ],
    };
    const container = document.createElement('div');
    const svg = new NotationRenderer({ container, width: 900 }).render(input);
    const timeline = readTimeline(svg, input.timeSignature);
    const [last, end] = timeline[0].stops.slice(-2);
    expect(end.beat).toBe(4);
    expect(placeOfBeat(timeline, 3.5).x).toBeCloseTo((last.x + end.x) / 2);
    expect(end.x).toBeGreaterThan(last.x);
  });

  it('on the system its measure is written on', () => {
    const whole = { pitch: 'C4', length: '1/1', dotted: true };
    const timeline = timelineOf(Array(6).fill(whole), [3, 2], 400);
    expect(timeline.length).toBeGreaterThan(1);
    const [, second] = timeline;
    expect(placeOfBeat(timeline, second.stops[0].beat).system).toBe(second.system);
    expect(second.top).toBeGreaterThan(timeline[0].bottom);
    expect(placeOfBeat(timeline, 35)).toMatchObject({
      system: timeline[timeline.length - 1].system,
    });
  });
});

describe('Which notehead is which note', () => {
  const headsOf = (input) =>
    readHeads(
      new NotationRenderer({ container: document.createElement('div'), width: 900 }).render({
        timeSignature: [4, 4],
        keySignature: 'C',
        ...input,
      }),
      input
    );

  it('a note tied on stands for the note it holds, across a barline too', () => {
    const notes = [
      { pitch: 'C4', length: '1/2' },
      { pitch: 'G#4', length: '1/2', tie: 'start' },
      { pitch: 'Ab4', length: '1/2', tie: 'stop' },
      { pitch: 'C4', length: '1/2' },
    ];
    expect(headsOf({ voices: [{ id: 'a', notes }] }).map((h) => h.key)).toEqual([
      '0|60',
      '2|68',
      '2|68',
      '6|60',
    ]);
  });

  it('two voices sharing a staff keep their own notes', () => {
    const voices = [
      { id: 'a', clef: 'treble', staff: 'upper', notes: ['E5', 'F5', 'G5', 'A5'].map(quarter) },
      { id: 'b', clef: 'treble', staff: 'upper', notes: [{ pitch: 'C4', length: '1/1' }] },
    ];
    expect(headsOf({ voices }).map((h) => [h.key, h.shape])).toEqual([
      ['0|76', 'black'],
      ['1|77', 'black'],
      ['2|79', 'black'],
      ['3|81', 'black'],
      ['0|60', 'whole'],
    ]);
  });
});
