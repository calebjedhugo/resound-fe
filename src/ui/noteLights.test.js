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
import { readHeads } from 'ui/noteLights';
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
  const { meshes, _engraving } = gate.notationDisplay;
  const [lights] = meshes[0].children;
  if (!lights || !lights.visible) return [];
  const { color } = lights.geometry.attributes;
  return _engraving.heads.filter((_, i) => color.getW(i * 4) > 0.5).map((h) => midiToPitch(h.midi));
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

  it('a wrong note lights nothing, and leaves the right ones green', async () => {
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

  it('a wrong note clears a timed gate', async () => {
    const [gate] = enter([{ song: ['C4', 'D4', 'E4', 'F4'].map(quarter) }]);
    ctx.addCreature({
      position: beside(gate),
      song: ['C4', 'D4', 'A4'].map(quarter),
      interval: 32,
      maxSpeed: 0,
    });
    let most = [];
    for (let i = 0; i < 60; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await runBeats(0.1);
      if (greenOn(gate).length > most.length) most = greenOn(gate);
    }
    expect(most).toEqual(['C4', 'D4']);
    expect(greenOn(gate)).toEqual([]);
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
    const lights = gate.notationDisplay.meshes.map((plane) => plane.children[0]);
    expect(lights.map((mesh) => drawn.includes(mesh))).toEqual([true, false, false, false]);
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
