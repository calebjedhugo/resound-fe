/**
 * The notes of a staff that are RIGHT SO FAR, lit green on it (DESIGN.md
 * "Right notes turn green"). The staff's texture is shared by every display
 * of that staff, so nothing is ever drawn into it: a display that has lit a
 * note lays green noteheads of its own over its planes, one draw per plane.
 *
 * Display only. What is right is the gate's to say (Gate._lightNotes).
 */
import * as THREE from 'three';
import SongMatcher from 'core/SongMatcher';
import { midiOf } from 'core/pitch';

/** One note of a song: when it is struck, and what it sounds as. */
export const onsetKey = (beat, pitch) => `${beat}|${midiOf(pitch)}`;

// --- Where the noteheads are ------------------------------------------------

/** An SVG element's offset in its drawing (the renderer only translates notes). */
function offsetIn(svg, element) {
  let x = 0;
  let y = 0;
  for (let node = element; node && node !== svg; node = node.parentNode) {
    const move = /translate\(\s*([-\d.e]+)[\s,]+([-\d.e]+)/.exec(node.getAttribute('transform'));
    if (move) {
      x += Number(move[1]);
      y += Number(move[2]);
    }
  }
  return { x, y };
}

const shapeOf = (head) => {
  const { classList } = head.closest('.note');
  if (classList.contains('note-whole')) return 'whole';
  return classList.contains('note-half') ? 'half' : 'black';
};

/**
 * Every notehead of an engraved staff and the note it stands for. A voice's
 * heads are drawn in its notes' order, system after system; a head tied on
 * stands for the note it holds. A staff whose heads can't be told apart this
 * way lights none ([]), never a wrong one.
 * @param {SVGElement} svg - the renderer's drawing
 * @param {{voices: Array<{notes: Array}>}} input - what it was given
 * @returns {Array<{x, y, midi, key, shape}>} x, y in viewBox units
 */
export function readHeads(svg, input) {
  const drawn = input.voices.map(() => []);
  const seen = new Map(); // system -> voices met so far (drawn in order)
  for (const group of svg.querySelectorAll('[data-voice-id]')) {
    const system = group.getAttribute('data-system-index');
    const voice = seen.get(system) || 0;
    seen.set(system, voice + 1);
    if (!drawn[voice]) return [];
    drawn[voice].push(...group.querySelectorAll('.note-head'));
  }
  const heads = [];
  for (let v = 0; v < drawn.length; v += 1) {
    const struck = [];
    SongMatcher.targetTimeline(input.voices[v].notes, (note, beat) => struck.push({ note, beat }));
    if (struck.length !== drawn[v].length) return [];
    struck.forEach(({ note, beat }, i) => {
      heads.push({
        ...offsetIn(svg, drawn[v][i]),
        midi: midiOf(note.pitch),
        key: onsetKey(beat, note.pitch),
        shape: shapeOf(drawn[v][i]),
      });
    });
  }
  return heads;
}

// --- The green noteheads ----------------------------------------------------

// One small texture for the whole game: a cell per notehead shape, drawn
// from the engraving's own glyph the first time a staff shows that shape
const SHAPES = ['black', 'half', 'whole'];
const CELL = { width: 80, height: 64 }; // viewBox units (a staff space is 20)
const CELL_SCALE = 2; // texels per unit
const INK = '#0b9a4a';
const GLOW = 'rgba(40, 255, 140, 0.95)';
const GLOW_BLUR = 13; // units
const GLOW_PASSES = 3;
const EDGE = 3; // how much wider than the black head it covers (units)

let atlas = null; // { texture, ctx, drawn: Set of shapes }

function getAtlas() {
  if (!atlas) {
    const canvas = document.createElement('canvas');
    canvas.width = CELL.width * SHAPES.length * CELL_SCALE;
    canvas.height = CELL.height * CELL_SCALE;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    atlas = { texture, ctx: canvas.getContext('2d'), drawn: new Set() };
  }
  return atlas;
}

/** Draw into the atlas the shapes of `svg`'s heads it doesn't hold yet. */
export function drawShapes(svg) {
  const { texture, ctx, drawn } = getAtlas();
  for (const head of svg.querySelectorAll('.note-head')) {
    const shape = shapeOf(head);
    if (!drawn.has(shape)) {
      const glyph = svg.querySelector(head.getAttribute('href'));
      const [dx, dy, sx, sy] = glyph
        .getAttribute('transform')
        .match(/-?[\d.]+/g)
        .map(Number);
      const path = new Path2D();
      path.addPath(new Path2D(glyph.getAttribute('d')), new DOMMatrix([sx, 0, 0, sy, dx, dy]));
      ctx.save();
      ctx.scale(CELL_SCALE, CELL_SCALE);
      ctx.translate(CELL.width * (SHAPES.indexOf(shape) + 0.5), CELL.height / 2);
      ctx.fillStyle = INK;
      ctx.strokeStyle = INK;
      ctx.lineWidth = EDGE;
      ctx.shadowColor = GLOW;
      ctx.shadowBlur = GLOW_BLUR * CELL_SCALE; // (a shadow ignores the scale)
      for (let i = 0; i < GLOW_PASSES; i += 1) {
        ctx.fill(path, glyph.getAttribute('fill-rule') || 'nonzero');
      }
      ctx.shadowColor = 'transparent';
      ctx.stroke(path);
      ctx.restore();
      drawn.add(shape);
      texture.needsUpdate = true;
    }
  }
}

function lightMaterial(map) {
  return new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    vertexColors: true, // each note's own fade (alpha)
    depthWrite: false,
  });
}

/** A quad per notehead, in the staff plane's own coordinates; all unlit. */
function lightGeometry(heads, [left, top, boxWidth, boxHeight], { width, height }) {
  const positions = [];
  const uvs = [];
  const index = [];
  heads.forEach((head, i) => {
    const cell = SHAPES.indexOf(head.shape);
    for (const [cx, cy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const x = head.x + (cx - 0.5) * CELL.width;
      const y = head.y + (0.5 - cy) * CELL.height;
      positions.push(
        ((x - left) / boxWidth - 0.5) * width,
        (0.5 - (y - top) / boxHeight) * height,
        0
      );
      uvs.push((cell + cx) / SHAPES.length, cy);
    }
    const v = i * 4;
    index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
  });
  const colours = new Float32Array(heads.length * 16).fill(1);
  for (let i = 3; i < colours.length; i += 4) colours[i] = 0;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 4));
  geometry.setIndex(index);
  return geometry;
}

/** ShaderPrewarm's stand-in: the program every lit staff draws with. */
export function noteLightStandIn() {
  const heads = [{ x: 0, y: 0, shape: 'black' }];
  return new THREE.Mesh(
    lightGeometry(heads, [0, 0, 1, 1], { width: 1, height: 1 }),
    lightMaterial(new THREE.Texture())
  );
}

const FADE_IN_PER_S = 10;
const FADE_OUT_PER_S = 3;

/** One display's green noteheads, laid over its staff planes. */
export default class NoteLights {
  /**
   * @param {THREE.Mesh[]} planes - the staff planes (one size, each scaled
   *   to its staff: the lights ride on them)
   * @param {{width: number, height: number}} size - the planes', unscaled
   * @param {{heads: Array, viewBox: number[]}} engraving
   */
  constructor(planes, size, { heads, viewBox }) {
    this.heads = heads;
    this.levels = new Float32Array(heads.length); // each note's light, 0..1
    this.geometry = lightGeometry(heads, viewBox, size);
    this.meshes = planes.map((plane) => {
      const mesh = new THREE.Mesh(this.geometry, lightMaterial(getAtlas().texture));
      mesh.visible = false;
      plane.add(mesh); // same place, drawn after it
      return mesh;
    });
  }

  /** Ease every note toward lit or unlit; writes only what changed. */
  update(isLit, deltaTime) {
    let changed = false;
    let any = false;
    const { color } = this.geometry.attributes;
    this.heads.forEach((head, i) => {
      const level = this.levels[i];
      const next = isLit(head)
        ? Math.min(1, level + FADE_IN_PER_S * deltaTime)
        : Math.max(0, level - FADE_OUT_PER_S * deltaTime);
      if (next > 0) any = true;
      if (next === level) return;
      this.levels[i] = next;
      changed = true;
      for (let v = 0; v < 4; v += 1) color.setW(i * 4 + v, next);
    });
    if (!changed) return;
    color.needsUpdate = true;
    for (const mesh of this.meshes) mesh.visible = any;
  }

  dispose() {
    this.geometry.dispose();
    for (const mesh of this.meshes) {
      mesh.material.dispose();
    }
  }
}
