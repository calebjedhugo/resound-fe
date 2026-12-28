/**
 * What a gate hears, on its staff (DESIGN.md "Right notes turn green, wrong
 * ones show red"): the notes that are RIGHT SO FAR lit green, and each WRONG
 * one written in red where it would stand; and, on a timed gate, a bar that
 * moves over it with the song. The staff's texture is shared by
 * every display of that staff, so nothing is ever drawn into it: a display
 * lays noteheads of its own over its planes, one draw per plane and colour.
 *
 * Display only. What is right or wrong is the gate's to say
 * (Gate._lightNotes).
 */
import * as THREE from 'three';
import { NotationRenderer } from 'resound-notation/NotationRenderer';
import { getKeySignature } from 'resound-notation/lib/keySignatures';
import { CLEF_CONSTANTS, pitchToStaffY } from 'resound-notation/lib/notePositions';
import SongMatcher from 'core/SongMatcher';
import { midiOf, parsePitch } from 'core/pitch';
import { onsetKey } from 'core/phraseFollower';

// The room a notehead and an accidental take up (viewBox units, half sizes)
const HEAD_BOX = { halfWidth: 14, halfHeight: 9 };
const SIGN_BOX = { halfWidth: 10, halfHeight: 26 };
const TOP_LINE = 10; // staff lines, from a staff's y
const BOTTOM_LINE = 90;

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
 * @returns {Array<{x, y, beat, midi, key, shape, system}>} x, y in viewBox units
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
        beat,
        midi: midiOf(note.pitch),
        key: onsetKey(beat, note.pitch),
        shape: shapeOf(drawn[v][i]),
        system: drawn[v][i].closest('[data-system-index]').getAttribute('data-system-index'),
      });
    });
  }
  return heads;
}

/**
 * What a note written in later must fit in with: the staves (each voice's
 * clef and height) and what stands on them, as boxes (viewBox units).
 */
export function readStaves(svg) {
  const staves = [...svg.querySelectorAll('[data-clef]')]
    .map((group) => ({
      system: group.getAttribute('data-system-index'),
      clef: group.getAttribute('data-clef'),
      y: offsetIn(svg, group).y,
    }))
    .filter(({ clef }) => clef in CLEF_CONSTANTS); // (a voice of rests has none)
  const signs = [...svg.querySelectorAll('.accidental')].filter(
    (sign) => !sign.closest('.key-signature')
  );
  const taken = [
    ...signs.map((sign) => ({ ...offsetIn(svg, sign), ...SIGN_BOX })),
    ...[...svg.querySelectorAll('.time-signature')].map((time) => {
      const { x, y } = offsetIn(svg, time);
      return { x, y: y + 50, halfWidth: 20, halfHeight: 40 };
    }),
  ];
  return { staves, taken };
}

const numberIn = (element, name) => Number(element.getAttribute(name));

/**
 * Where each beat of the song stands: per system, the x of everything written
 * in it by the beat it is written at, and the box its staves fill.
 * @param {SVGElement} svg
 * @param {?number[]} timeSignature
 * @returns {Array<{system: string, top: number, bottom: number,
 *   stops: Array<{beat: number, x: number}>}>} in the song's order, every
 *   system's last stop its end (its last bar line)
 */
export function readTimeline(svg, timeSignature) {
  const [count, unit] = timeSignature || [4, 4];
  const measure = (count * 4) / unit;
  const systems = new Map();
  for (const staff of svg.querySelectorAll('[data-system-index]')) {
    const system = staff.getAttribute('data-system-index');
    if (!systems.has(system)) {
      systems.set(system, { system, top: Infinity, bottom: -Infinity, xs: new Map() });
    }
    const entry = systems.get(system);
    const { x, y } = offsetIn(svg, staff);
    entry.top = Math.min(entry.top, y + TOP_LINE);
    entry.bottom = Math.max(entry.bottom, y + BOTTOM_LINE);
    const from = numberIn(staff, 'data-start-measure') * measure;
    for (const written of staff.querySelectorAll('[data-beat]')) {
      const beat = from + numberIn(written, 'data-beat');
      const at = offsetIn(svg, written).x;
      entry.xs.set(beat, Math.min(at, entry.xs.get(beat) ?? Infinity));
    }
    const lines = [...staff.querySelectorAll('.staff-line')].map((line) => numberIn(line, 'x2'));
    const end = (numberIn(staff, 'data-end-measure') + 1) * measure;
    // (a voice sharing another's staff draws no lines of its own)
    if (lines.length > 0) entry.xs.set(end, x + Math.max(...lines));
  }
  return [...systems.values()].map(({ xs, ...entry }) => ({
    ...entry,
    stops: [...xs].map(([beat, x]) => ({ beat, x })).sort((a, b) => a.beat - b.beat),
  }));
}

/** Where `beat` of the song stands: its system and x (null: nowhere). */
export function placeOfBeat(timeline, beat) {
  const entry = timeline.find(({ stops }) => beat < stops[stops.length - 1].beat);
  if (!entry) return null;
  const { stops } = entry;
  const next = stops.findIndex((stop) => stop.beat > beat);
  if (next === 0) return { ...entry, x: stops[0].x };
  const [a, b] = [stops[next - 1], stops[next]];
  return { ...entry, x: a.x + ((beat - a.beat) / (b.beat - a.beat)) * (b.x - a.x) };
}

// --- The ink ----------------------------------------------------------------

// One texture for the whole game, a cell per thing drawn: the noteheads in
// green, and in red with the accidentals and the ledger line a wrong note may
// need. The glyphs are the engraver's own, from a staff that shows them all.
const HEADS = ['black', 'half', 'whole'];
const SIGNS = { '#': 'sharp', b: 'flat', '': 'natural', '##': 'doubleSharp', bb: 'doubleFlat' };
const CELLS = [
  ...HEADS.map((shape) => `right-${shape}`),
  ...HEADS.map((shape) => `wrong-${shape}`),
  ...Object.values(SIGNS),
  'ledger',
  'bar',
];
const PROBE = [
  { pitch: 'G4', length: '1/1' },
  { pitch: 'G4', length: '1/2' },
  ...['G4', 'C#5', 'Bb4', 'F4', 'C##5', 'Abb4'].map((pitch) => ({ pitch, length: '1/4' })),
];
const CELL = { width: 80, height: 96 }; // viewBox units (a staff space is 20)
const CELL_SCALE = 2; // texels per unit
const RIGHT = { ink: '#0b9a4a', glow: 'rgba(40, 255, 140, 0.95)' };
const WRONG = { ink: '#e01b32', glow: 'rgba(255, 70, 80, 0.95)' };
const GLOW_BLUR = 13; // units
const GLOW_PASSES = 3;
const EDGE = 3; // how much wider than a black head its colour covers (units)
const LEDGER = { halfWidth: 20, thickness: 4 };
const BAR = { ink: '#2b6cf0', glow: 'rgba(120, 190, 255, 0.9)', width: 5 };

let ink = null; // the texture

/** An engraved glyph (or a sign made of two) as a path about its own origin. */
function glyphPath(svg, element) {
  const path = new Path2D();
  const uses = element.matches('use') ? [element] : [...element.querySelectorAll('use')];
  for (const use of uses) {
    const { x } = use === element ? { x: 0 } : offsetIn(element, use);
    const glyph = svg.querySelector(use.getAttribute('href'));
    const [dx, dy, sx, sy] = glyph
      .getAttribute('transform')
      .match(/-?[\d.]+/g)
      .map(Number);
    path.addPath(new Path2D(glyph.getAttribute('d')), new DOMMatrix([sx, 0, 0, sy, x + dx, dy]));
  }
  return path;
}

function drawCell(ctx, name, path, { ink: colour, glow }) {
  ctx.save();
  ctx.scale(CELL_SCALE, CELL_SCALE);
  ctx.translate(CELL.width * (CELLS.indexOf(name) + 0.5), CELL.height / 2);
  ctx.fillStyle = colour;
  ctx.strokeStyle = colour;
  ctx.lineWidth = EDGE;
  ctx.shadowColor = glow;
  ctx.shadowBlur = GLOW_BLUR * CELL_SCALE; // (a shadow ignores the scale)
  for (let i = 0; i < GLOW_PASSES; i += 1) ctx.fill(path, 'evenodd');
  ctx.shadowColor = 'transparent';
  ctx.stroke(path);
  ctx.restore();
}

/**
 * The ink, drawn on first use. main.js asks for it at boot, so no note lit
 * mid-game waits for it.
 */
export function noteInk() {
  if (ink) return ink;
  const canvas = document.createElement('canvas');
  canvas.width = CELL.width * CELLS.length * CELL_SCALE;
  canvas.height = CELL.height * CELL_SCALE;
  const ctx = canvas.getContext('2d');
  const svg = new NotationRenderer({
    container: document.createElement('div'),
    width: 2000,
  }).render({ keySignature: 'G', voices: [{ id: 'v0', clef: 'treble', notes: PROBE }] });
  for (const shape of HEADS) {
    const head = [...svg.querySelectorAll('.note-head')].find((h) => shapeOf(h) === shape);
    const path = glyphPath(svg, head);
    drawCell(ctx, `right-${shape}`, path, RIGHT);
    drawCell(ctx, `wrong-${shape}`, path, WRONG);
  }
  for (const sign of Object.values(SIGNS)) {
    drawCell(ctx, sign, glyphPath(svg, svg.querySelector(`.accidental.${sign}`)), WRONG);
  }
  const line = new Path2D();
  const { halfWidth, thickness } = LEDGER;
  line.rect(-halfWidth, -thickness / 2, 2 * halfWidth, thickness);
  drawCell(ctx, 'ledger', line, { ...WRONG, glow: 'transparent' });
  // (taller than its cell: the bar is stretched to its staves' height)
  const bar = new Path2D();
  bar.rect(-BAR.width / 2, -CELL.height, BAR.width, 2 * CELL.height);
  drawCell(ctx, 'bar', bar, BAR);
  ink = new THREE.CanvasTexture(canvas);
  ink.colorSpace = THREE.SRGBColorSpace;
  return ink;
}

// --- Laying it over the staff -----------------------------------------------

function inkMaterial(map) {
  return new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    vertexColors: true, // each note's own fade (alpha)
    depthWrite: false,
  });
}

const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];

/** Quads of ink over every plane of a display, each with its own fade. */
class InkLayer {
  /**
   * @param {number} count - quads
   * @param {THREE.Mesh[]} planes - the staff planes (one size, each scaled
   *   to its staff: the ink rides on them)
   * @param {{width: number, height: number}} size - the planes', unscaled
   * @param {number[]} viewBox - the staff's
   */
  constructor(count, planes, size, viewBox, map = noteInk()) {
    this.size = size;
    this.viewBox = viewBox;
    const index = [];
    for (let v = 0; v < count * 4; v += 4) index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    const colours = new Float32Array(count * 16).fill(1);
    for (let i = 3; i < colours.length; i += 4) colours[i] = 0;
    this.geometry = new THREE.BufferGeometry();
    const attribute = (name, array, itemSize) =>
      this.geometry.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
    attribute('position', new Float32Array(count * 12), 3);
    attribute('uv', new Float32Array(count * 8), 2);
    attribute('color', colours, 4);
    this.geometry.setIndex(index);
    // Quads are written later, anywhere on the plane or a little past it
    const reach = 2 * Math.max(size.width, size.height);
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
    this.meshes = planes.map((plane) => {
      const mesh = new THREE.Mesh(this.geometry, inkMaterial(map));
      mesh.visible = false;
      plane.add(mesh); // same place, drawn after it
      return mesh;
    });
  }

  /** Put a cell of ink at (x, y), viewBox units, stretched to `height`. */
  place(quad, { cell, x, y, height = CELL.height }) {
    const { position, uv } = this.geometry.attributes;
    const [left, top, boxWidth, boxHeight] = this.viewBox;
    CORNERS.forEach(([cx, cy], corner) => {
      const v = quad * 4 + corner;
      const px = x + (cx - 0.5) * CELL.width;
      const py = y + (0.5 - cy) * height;
      position.array[v * 3] = ((px - left) / boxWidth - 0.5) * this.size.width;
      position.array[v * 3 + 1] = (0.5 - (py - top) / boxHeight) * this.size.height;
      uv.array[v * 2] = (CELLS.indexOf(cell) + cx) / CELLS.length;
      uv.array[v * 2 + 1] = cy;
    });
    position.needsUpdate = true;
    uv.needsUpdate = true;
  }

  fade(quad, alpha) {
    const { color } = this.geometry.attributes;
    for (let v = 0; v < 4; v += 1) color.array[(quad * 4 + v) * 4 + 3] = alpha;
    color.needsUpdate = true;
  }

  show(visible) {
    for (const mesh of this.meshes) mesh.visible = visible;
  }

  dispose() {
    this.geometry.dispose();
    for (const mesh of this.meshes) mesh.material.dispose();
  }
}

/** ShaderPrewarm's stand-in: the program all this ink draws with. */
export function noteLightStandIn() {
  const holder = new THREE.Group();
  const size = { width: 1, height: 1 };
  const layer = new InkLayer(1, [holder], size, [0, 0, 1, 1], new THREE.Texture());
  layer.show(true);
  return holder;
}

const FADE_IN_PER_S = 10;
const FADE_OUT_PER_S = 3;
const eased = (level, on, deltaTime) =>
  on
    ? Math.min(1, level + FADE_IN_PER_S * deltaTime)
    : Math.max(0, level - FADE_OUT_PER_S * deltaTime);

/** One display's green noteheads. */
export class RightNotes {
  constructor(planes, size, { heads, viewBox }) {
    this.heads = heads;
    this.levels = new Float32Array(heads.length); // each note's light, 0..1
    this.layer = new InkLayer(heads.length, planes, size, viewBox);
    heads.forEach(({ x, y, shape }, i) => this.layer.place(i, { cell: `right-${shape}`, x, y }));
  }

  /** Ease every note toward lit or unlit; writes only what changed. */
  update(isLit, deltaTime) {
    let changed = false;
    let any = false;
    this.heads.forEach((head, i) => {
      const next = eased(this.levels[i], isLit(head), deltaTime);
      if (next > 0) any = true;
      if (next === this.levels[i]) return;
      this.levels[i] = next;
      this.layer.fade(i, next);
      changed = true;
    });
    if (changed) this.layer.show(any);
  }
}

const BAR_LEVEL = 0.8;
const BAR_PAST = 14; // how far it reaches past its staves (units)

/** The bar that moves over one display's staff with the song. */
export class SongBar {
  constructor(planes, size, { timeline, viewBox }) {
    this.timeline = timeline;
    this.level = 0;
    this.layer = new InkLayer(1, planes, size, viewBox);
  }

  /** @param {?number} beat - of the song; null: it fades where it stands */
  update(beat, deltaTime) {
    const place = beat === null ? null : placeOfBeat(this.timeline, beat);
    if (place) {
      const { x, top, bottom } = place;
      this.at = { system: place.system, x };
      const height = bottom - top + 2 * BAR_PAST;
      this.layer.place(0, { cell: 'bar', x, y: (top + bottom) / 2, height });
    }
    const level = eased(this.level, Boolean(place), deltaTime);
    if (level === this.level) return;
    this.level = level;
    this.layer.fade(0, level * BAR_LEVEL);
    this.layer.show(level > 0);
  }
}

// --- Wrong notes ------------------------------------------------------------

const MAX_WRONG = 8; // shown at once
const QUADS_EACH = 14; // its head, its accidental, and ledger lines
const SIGN_OFFSET = 30; // head centre back to accidental centre (the engraver's)
const LINE_STEP = 20;

const overlaps = (a, b) =>
  Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth &&
  Math.abs(a.y - b.y) < a.halfHeight + b.halfHeight;

/** How a key alters a letter: '#', 'b' or ''. */
function keyAlteration(keySignature, letter) {
  const { type, accidentals } = getKeySignature(keySignature || 'C');
  if (!accidentals.includes(letter)) return '';
  return type === 'sharp' ? '#' : 'b';
}

/**
 * Where a wrong note is written: on the staff nearest its pitch, in line with
 * the note that was due (`beat`), or between notes where `beat` stands, stepping right until it is clear of what
 * stands there, with the accidental it needs. A right pitch at the wrong time
 * is that very note, in red.
 * @param {{pitch: string, beat: number}} note
 * @param {object} engraving
 * @param {?string} keySignature
 * @param {object[]} others - the boxes of the wrong notes already written
 * @returns {{quads: Array<{cell, x, y}>, boxes: object[]}}
 */
export function writeWrongNote({ pitch, beat }, engraving, keySignature, others = []) {
  const { heads, staves, taken, viewBox, timeline = [] } = engraving;
  const struck = heads.filter((head) => head.beat === beat);
  const between = struck.length > 0 ? null : placeOfBeat(timeline, beat);
  const column = struck.length > 0 ? struck : heads;
  const due = !between && column.find((head) => head.midi === midiOf(pitch));
  if (due) {
    return { quads: [{ cell: `wrong-${due.shape}`, x: due.x, y: due.y }], boxes: [] };
  }
  const { shape, system } = between ? { shape: 'black', system: between.system } : column[0];
  const heights = staves
    .filter((staff) => staff.system === system)
    .map((staff) => ({ staff, y: pitchToStaffY(pitch, staff.clef) }));
  const outside = ({ y }) => Math.max(TOP_LINE - y, y - BOTTOM_LINE, 0);
  const { staff, y: height } = heights.reduce((a, b) => (outside(b) < outside(a) ? b : a));
  const y = staff.y + height;

  // The accidental: what the key doesn't already say, or what another note
  // on the same line might be taken to say
  const { letter, accidental } = parsePitch(pitch);
  const signed =
    accidental !== keyAlteration(keySignature, letter) ||
    heads.some((head) => head.system === system && Math.abs(head.y - y) < 1);

  const boxesAt = (x) => [
    { x, y, ...HEAD_BOX },
    ...(signed ? [{ x: x - SIGN_OFFSET, y, ...SIGN_BOX }] : []),
  ];
  const standing = [...heads.map((head) => ({ ...head, ...HEAD_BOX })), ...taken, ...others];
  const rightmost = viewBox[0] + viewBox[2] - 2 * HEAD_BOX.halfWidth;
  let x = between ? between.x : Math.min(...column.map((head) => head.x));
  while (
    x < rightmost &&
    boxesAt(x).some((box) => standing.some((other) => overlaps(box, other)))
  ) {
    x += 2;
  }

  const quads = [{ cell: `wrong-${shape}`, x, y }];
  if (signed) quads.push({ cell: SIGNS[accidental], x: x - SIGN_OFFSET, y });
  for (let line = TOP_LINE - LINE_STEP; line >= height; line -= LINE_STEP) {
    quads.push({ cell: 'ledger', x, y: staff.y + line });
  }
  for (let line = BOTTOM_LINE + LINE_STEP; line <= height; line += LINE_STEP) {
    quads.push({ cell: 'ledger', x, y: staff.y + line });
  }
  return { quads: quads.slice(0, QUADS_EACH), boxes: boxesAt(x) };
}

/** One display's wrong notes, in red. */
export class WrongNotes {
  constructor(planes, size, engraving, keySignature) {
    this.engraving = engraving;
    this.keySignature = keySignature;
    this.slots = new Array(MAX_WRONG).fill(null); // { key, level, count, boxes }
    this.layer = new InkLayer(MAX_WRONG * QUADS_EACH, planes, size, engraving.viewBox);
  }

  /** Write each note of `wanted` ({ pitch, beat }), ease out the rest. */
  update(wanted, deltaTime) {
    for (const note of wanted) {
      const key = onsetKey(note.beat, note.pitch);
      if (!this.slots.some((slot) => slot && slot.key === key)) this._write(note, key);
    }
    let any = false;
    this.slots.forEach((slot, s) => {
      if (!slot) return;
      const on = wanted.some(({ beat, pitch }) => onsetKey(beat, pitch) === slot.key);
      const level = eased(slot.level, on, deltaTime);
      if (level !== slot.level) {
        slot.level = level;
        for (let q = 0; q < slot.count; q += 1) this.layer.fade(s * QUADS_EACH + q, level);
      }
      if (level > 0) any = true;
      else this.slots[s] = null;
    });
    this.layer.show(any);
  }

  _write(note, key) {
    const free = this.slots.indexOf(null);
    if (free === -1) return; // it waits for one of those shown to go
    const others = this.slots.flatMap((slot) => (slot ? slot.boxes : []));
    const { quads, boxes } = writeWrongNote(note, this.engraving, this.keySignature, others);
    quads.forEach((quad, q) => this.layer.place(free * QUADS_EACH + q, quad));
    this.slots[free] = { key, level: 0, count: quads.length, boxes };
  }
}
