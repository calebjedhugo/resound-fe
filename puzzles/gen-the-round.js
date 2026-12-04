// Generates the level `the-round` (The Round), the entry area of a two-area
// network: its exit door links on to `the-bell`.
//
// THE IDEA: three small rooms around one pillar, and EVERY gate hears EVERY
// singer (all ranges reach every gate from anywhere), so where a creature
// stands never matters: only WHO is singing, and WHEN they started.
//   * Room NW: two identical twins singing the same tune together JAM the
//     first door (a doubled voice is a foreign note), and so does the ground
//     bass singing with them. Take a twin and the bass: G1 hears the tune.
//   * Room NE: the moment you let a creature out of the pole sets its phase.
//     Let the ground out at the start of a phrase and G2 hears tune + ground.
//   * Room SE: the twin you removed as NOISE is the answer. Let out two bars
//     LATE it sings a ROUND with the twin left behind; and now the ground
//     you placed in room 2 is the noise (G3 wants the two-voice round
//     alone): reach back across the gap and take it. Each door behind you
//     snaps shut as the new voice enters (it hears that voice as a wrong
//     note). Crossing G3 means carrying the ground: the next area needs it.
//
// MUSIC: D major, 4/4, 120 bpm. Every phrase is two bars: six beats sung,
// then a half-note BREATH that every voice shares, so the whole level falls
// silent together for 2 beats in every 8 (choral phrasing; it also re-arms
// a gate's red flash after every phrase: Gate.onNoteCaptured wakes a gate
// once a silence > PHRASE_GAP_BEATS has passed).
//   Each 2-bar phrase sits on ONE harmonic pattern, | I . IV ii | V7 . (breath) |,
//   so the three phrases of the tune T = X Y Z fit against each other in any
//   pairing: a true round. Three textures, three registers:
//     X (mid, the tune's head, dotted):  F#5. E5 D5 B4 | C#5 (half)  | breath
//     Y (high, eighths, the climax):     (8th rest) D5 A5 B5.(tied over the beat) D5 E5 | G5 (half) | breath
//     Z (low, long notes):               D4 (half) G4 (half) | E4 (half) | breath
//   Two voices alone carry it: every downbeat a sixth/tenth or the V7 tritone, 11 of the
//   16 two-voice beats imperfect, the rest the V7's tritone or three weak-beat
//   fifths, no octaves (three phrases cannot all sound in thirds against each
//   other on one triad, so some pair must take a root and fifth somewhere).
//   N, the ground (creature D, interval 8): D3 F#3 B2 E3 | A2 (half) | breath:
//     I - I6 - IV6 - ii - V, a fifths cycle cadencing across the breath onto D3.
//   G1 (`round-g1`) = T.   G2 (`round-g2`) = T + N N N.
//   G3 (`round-exit`) = the two-voice round: the leader's Y Z X over the
//     follower's X Y Z (written from the follower's entry, so it opens one
//     tune-length after the late twin's first note). It is a DOOR to
//     `the-bell`'s `bell-entry` (EXIT_SONG and GROUND are exported).
//   A round of three phrases two bars apart is also a round four bars apart
//   (the other twin leads): G3 accepts both, nothing else.
//
// LAYOUT (grid cells, x east, z south, north = -z; one storey, no ramps):
//   NW room x -3..-1, z -3..-1 (start: player at (-2,-3) facing south, the
//   three singers in a row ahead along z=-1, G1 on the left).
//   NE room x 1..3, z -3..-1.   SE room x 1..3, z 1..3.   SW: empty void.
//   Walls: column x=0 z -2..2 (incl. the pillar (0,0)), row z=0 x -3..-1;
//   outer ring (row z=-4, columns x=-4 and x=4, row z=4). Between NE and SE
//   the cells (1,0) and (2,0) are a GAP (no floor, no wall): a window.
//   G1 (0,-3) NW<->NE, G2 (3,0) NE<->SE, G3 (0,3) out of SE (west).
//   Twins B (-3,-1), C (-1,-1) and the ground D (-2,-1) start in NW's south
//   row, built in one frame, so in phase, AWAY from G1's mouth: a creature
//   pushed ahead into a gate's mouth wedges there (creatures never enter
//   gates), and the twin left behind is never on the walk to G1.
//   Every wall and gate stands on a tile (the editor's validator).
//
// WHY EVERY ELEMENT IS REQUIRED:
//   * B: the tune every gate needs. C: the twin whose doubling jams G1 and
//     whose late entry is the round's second voice. D: G2's bass, and the
//     voice that jams G1 and G3.
//   * The order is forced: G1 needs D and C silent; G2 needs D singing (so D
//     is let out past G1, in NE) and one twin; G3 needs both twins two bars
//     apart and D silent (so C is let out past G2, in SE, and D is taken
//     back: in either order).
//   * The GAP: once through G2 the player must take D (in NE) back. The pole
//     never passes a gate, and a wall would hide D; the gap is the window the
//     pole reaches through. It is not walkable (no floor), so NE and SE still
//     join only through G2.
//   * The other walls: column x=0 and row z=0 (NW side) keep NW sealed from
//     the others for feet, eyes and the pole; the outer ring closes each room.
//   * Range 22: every creature, anywhere in any room, reaches every gate
//     (max 20.9, checked): the puzzle is purely who sings and when.
//
// NEVER SOFT-LOCKS: every creature stays absorbable from its own room (or
// across the gap); any wrong release is undone by absorbing that creature
// again (the doors behind reopen on the next clean loop); all doors are
// two-way, and the twins hold the exit door open while you carry the ground.
//
// Edit this generator and rerun; do NOT hand-edit the level in the editor:
//   node puzzles/gen-the-round.js /tmp/the-round.json &&
//     node scripts/puzzles.mjs import /tmp/the-round.json
// `--table` also prints the solved state beat by beat. require()d, it writes
// nothing and exports { puzzle, EXIT_GATE_ID, EXIT_SONG, GROUND }.
const fs = require('fs');

const WORLD_SCALE = 3;
const CREATURE_RADIUS = 0.9;
const TEMPO = 120;
const RANGE = 22;

// --- music ---------------------------------------------------------------
const n = (pitch, length, dotted) => (dotted ? { pitch, length, dotted: true } : { pitch, length });
const q = (p) => n(p, '1/4');
const e = (p) => n(p, '1/8');
const dq = (p) => n(p, '1/4', true);
const h = (p) => n(p, '1/2');
const rest = (length) => ({ length });
const BREATH = rest('1/2');

const X = [dq('F#5'), e('E5'), q('D5'), q('B4'), h('C#5'), BREATH];
const Y = [rest('1/8'), e('D5'), e('A5'), dq('B5'), e('D5'), e('E5'), h('G5'), BREATH];
const Z = [h('D4'), h('G4'), h('E4'), BREATH];
const T = [...X, ...Y, ...Z];
const N = [q('D3'), q('F#3'), q('B2'), q('E3'), h('A2'), BREATH];

const clone = (v) => JSON.parse(JSON.stringify(v));
const G1_SONG = clone(T);
const G2_SONG = {
  voices: [
    { id: 'tune', clef: 'treble', notes: clone(T) },
    { id: 'ground', clef: 'bass', notes: clone([...N, ...N, ...N]) },
  ],
  staffGroups: [{ type: 'brace', voiceIds: ['tune', 'ground'] }],
};
const EXIT_SONG = {
  voices: [
    { id: 'leader', clef: 'treble', notes: clone([...Y, ...Z, ...X]) },
    { id: 'follower', clef: 'treble', notes: clone(T) },
  ],
  staffGroups: [{ type: 'brace', voiceIds: ['leader', 'follower'] }],
};
const EXIT_GATE_ID = 'round-exit';
const GROUND = { song: clone(N), interval: 8, audibleRange: RANGE };

// --- layout (grid cells) ----------------------------------------------------
const ROOMS = {
  NW: { x1: -3, z1: -3, x2: -1, z2: -1 },
  NE: { x1: 1, z1: -3, x2: 3, z2: -1 },
  SE: { x1: 1, z1: 1, x2: 3, z2: 3 },
};
const GAP = [
  [1, 0],
  [2, 0],
];
const GATES = [
  { id: 'round-g1', x: 0, z: -3, facing: 'east', song: G1_SONG },
  { id: 'round-g2', x: 3, z: 0, facing: 'south', song: G2_SONG },
  {
    id: EXIT_GATE_ID,
    x: 0,
    z: 3,
    facing: 'east',
    song: EXIT_SONG,
    link: { puzzleId: 'the-bell', gateId: 'bell-entry' },
  },
];
const CREATURES = [
  { name: 'B', x: -3, z: -1, song: T, interval: 24 },
  { name: 'C', x: -1, z: -1, song: T, interval: 24 },
  { name: 'D', x: -2, z: -1, song: N, interval: 8 },
];
const SPAWN = { x: -2, y: 0, z: -3, facing: 'south' };

const walls = new Set();
const wall = (x, z) => walls.add(`${x},${z}`);
for (let z = -2; z <= 2; z += 1) wall(0, z); // the column (incl. the pillar)
[-3, -2, -1].forEach((x) => wall(x, 0)); // NW's south side
for (let x = -4; x <= 4; x += 1) wall(x, -4); // north
for (let z = -3; z <= 0; z += 1) wall(-4, z); // west of NW
for (let z = -3; z <= 4; z += 1) wall(4, z); // east of NE and SE
for (let x = 0; x <= 3; x += 1) wall(x, 4); // south of SE

const cellsOf = (keys) => [...keys].map((k) => k.split(',').map(Number));
const tiles = [
  ...Object.values(ROOMS).map((r) => ({ elevation: 0, ...r })),
  ...GATES.map((g) => ({ elevation: 0, x1: g.x, z1: g.z, x2: g.x, z2: g.z })),
  ...cellsOf(walls)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .map(([x, z]) => ({ elevation: 0, x1: x, z1: z, x2: x, z2: z })),
];

const entities = [];
CREATURES.forEach((c) =>
  entities.push({
    type: 'creature',
    position: { x: c.x, y: 0, z: c.z },
    data: { song: clone(c.song), interval: c.interval, audibleRange: RANGE },
  })
);
GATES.forEach((g) => {
  const gate = {
    type: 'gate',
    id: g.id,
    facing: g.facing,
    position: { x: g.x, y: 0, z: g.z },
    song: clone(g.song),
  };
  if (g.link) gate.link = clone(g.link);
  entities.push(gate);
});
cellsOf(walls)
  .sort((a, b) => a[1] - b[1] || a[0] - b[0])
  .forEach(([x, z]) => entities.push({ type: 'wall', position: { x, y: 0, z } }));

const puzzle = {
  id: 'the-round',
  name: 'The Round',
  difficulty: 2,
  tempo: TEMPO,
  keySignature: 'D',
  timeSignature: [4, 4],
  teaches: ['record', 'playback'],
  playerStart: SPAWN,
  tiles,
  entities,
};

// ---------------------------------------------------------------------------
// Constraint checker: prove the design before it reaches the game.
// ---------------------------------------------------------------------------
const NOTE_MAP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC = { '#': 1, b: -1, '': 0 };
const midi = (p) => {
  const [, l, acc, oct] = p.match(/^([A-G])([#b]?)(\d)$/);
  return NOTE_MAP[l] + ACC[acc] + (Number(oct) + 1) * 12;
};
const PCS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pcName = (m) => PCS[m % 12];
const nameOf = (m) => `${pcName(m)}${Math.floor(m / 12) - 1}`;
const beatsOf = (note) =>
  ({ '1/1': 4, '1/2': 2, '1/4': 1, '1/8': 0.5 })[note.length] * (note.dotted ? 1.5 : 1);
const lenOf = (song) => song.reduce((s, note) => s + beatsOf(note), 0);
const onsetsOf = (song, phase = 0) => {
  let t = phase;
  const out = [];
  song.forEach((note) => {
    if (note.pitch) out.push({ beat: t, pitch: note.pitch, dur: beatsOf(note) });
    t += beatsOf(note);
  });
  return out;
};
const voicesOf = (song) => (Array.isArray(song) ? [song] : song.voices.map((v) => v.notes));

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

// 1. Lengths, breaths, back-to-back singers.
[
  ['X', X],
  ['Y', Y],
  ['Z', Z],
  ['N', N],
].forEach(([label, phrase]) => {
  check(`${label} is two bars`, lenOf(phrase) === 8, lenOf(phrase));
  const last = phrase[phrase.length - 1];
  check(`${label} ends with a breath of >= 1.5 beats`, !last.pitch && beatsOf(last) >= 1.5);
});
GATES.forEach((g) =>
  voicesOf(g.song).forEach((v, i) =>
    check(`${g.id} voice ${i} is the tune's 24 beats`, lenOf(v) === 24, lenOf(v))
  )
);
CREATURES.forEach((c) =>
  check(`${c.name} sings back to back`, c.interval === lenOf(c.song), `${c.interval}`)
);

// Eighth-note grids (sounding MIDI or null) of a voice over `beats`, from `phase`
const gridOf = (song, phase, beats) => {
  const one = [];
  song.forEach((note) => {
    for (let i = 0; i < beatsOf(note) * 2; i += 1) {
      one.push(note.pitch ? { m: midi(note.pitch), on: i === 0 } : null);
    }
  });
  const len = one.length;
  return Array.from({ length: beats * 2 }, (_, i) => one[(((i - phase * 2) % len) + len) % len]);
};
// The three states the level can hold for long: the solved two-voice round
// (C two bars behind B), G2's tune over the ground, and the moment in SE with
// all three singing (before the ground is taken back)
const STATES = {
  round: [gridOf(T, 0, 24), gridOf(T, 8, 24)],
  'tune+ground': [gridOf(T, 0, 24), gridOf(N, 0, 24)],
  'round+ground': [gridOf(T, 0, 24), gridOf(T, 8, 24), gridOf(N, 0, 24)],
};

// 2. Voice leading, eighth grid, every pair, the loop seam included.
Object.entries(STATES).forEach(([state, vs]) => {
  const L = vs[0].length;
  const parallels = [];
  const clashes = [];
  const unisons = [];
  for (let a = 0; a < vs.length; a += 1) {
    for (let b = a + 1; b < vs.length; b += 1) {
      for (let i = 0; i < L; i += 1) {
        const j = (i + 1) % L;
        const [a0, a1, b0, b1] = [vs[a][i], vs[a][j], vs[b][i], vs[b][j]];
        if (a0 && b0) {
          const iv = Math.abs(a0.m - b0.m) % 12;
          if (iv === 1 || iv === 11) clashes.push(`${a}/${b}@${i / 2}`);
          if (a0.m === b0.m) unisons.push(`${a}/${b}@${i / 2}`);
        }
        if (a0 && a1 && b0 && b1 && a0.m !== a1.m && b0.m !== b1.m) {
          const i0 = Math.abs(a0.m - b0.m) % 12;
          const i1 = Math.abs(a1.m - b1.m) % 12;
          if (i0 === i1 && (i0 === 0 || i0 === 7)) parallels.push(`${a}/${b}->${j / 2}`);
        }
      }
    }
  }
  check(`${state}: no parallel fifths or octaves`, !parallels.length, parallels.join(' '));
  check(`${state}: no minor seconds / major sevenths`, !clashes.length, clashes.join(' '));
  check(`${state}: no unisons`, !unisons.length, unisons.join(' '));
  // a shared silence of more than one beat in every 8-beat block
  const gaps = [];
  for (let block = 0; block < L; block += 16) {
    let run = 0;
    let best = 0;
    for (let i = block; i < block + 16; i += 1) {
      run = vs.every((v) => !v[i]) ? run + 1 : 0;
      best = Math.max(best, run);
    }
    if (best <= 2) gaps.push(block / 2);
  }
  check(
    `${state}: everyone breathes together (> 1 beat) every 8 beats`,
    !gaps.length,
    gaps.join(',')
  );
});
// The two-voice round alone must sound full: on every bar's downbeat its
// dyad is a third/sixth (or the dominant's tritone in bar 2), elsewhere a
// third/sixth, the V7's tritone/seventh, or at most a few open fifths. (Three
// phrases cannot ALL sound in thirds against each other on one triad: some
// pair of the three takes the triad's root and fifth. Those fifths fall on
// weak beats here, never on a downbeat, and there are no octaves at all.)
const IMPERFECT = [3, 4, 8, 9];
const [r1, r2] = STATES.round;
const bad = [];
let imperfect = 0;
let sounding = 0;
let fifths = 0;
for (let i = 0; i < r1.length; i += 2) {
  if (!r1[i] || !r2[i]) continue; // a lone voice (the arpeggio's entry after the breath)
  sounding += 1;
  const iv = Math.abs(r1[i].m - r2[i].m) % 12;
  const beat = (i / 2) % 8;
  const dominant = beat >= 4 && [2, 6, 10].includes(iv);
  if (IMPERFECT.includes(iv)) imperfect += 1;
  else if (iv === 7 && beat % 4 !== 0) fifths += 1;
  else if (!dominant) bad.push(`${i / 2}:${iv}`);
}
check(
  'the round alone: thirds/sixths on the downbeats, no octaves, <= 3 open fifths',
  !bad.length && fifths <= 3 && imperfect * 3 >= sounding * 2,
  `${imperfect}/${sounding} beats imperfect, ${fifths} weak-beat fifths; ${bad.join(' ')}`
);
const HARMONY = [
  ['D', 'F#', 'A'],
  ['D', 'F#', 'A'],
  ['G', 'B', 'D'],
  ['G', 'B', 'D', 'E'],
  ['A', 'C#', 'E', 'G'],
  ['A', 'C#', 'E', 'G'],
];
const offChord = [];
[X, Y, Z, N].forEach((phrase, k) =>
  gridOf(phrase, 0, 8).forEach((s, i) => {
    if (s && i % 2 === 0 && i < 12 && !HARMONY[i / 2].includes(pcName(s.m))) {
      offChord.push(`${'XYZN'[k]}@${i / 2}`);
    }
  })
);
check(
  'every voice is on the pattern I I IV IV/ii V7 V7 on the beats',
  !offChord.length,
  offChord.join(' ')
);
const highest = Math.max(
  ...gridOf(T, 0, 24)
    .filter(Boolean)
    .map((s) => s.m)
);
check(
  'one climax (B5, in Y)',
  gridOf(Y, 0, 8).some((s) => s && s.m === highest),
  nameOf(highest)
);

// 3. The matching model (phraseMatching in miniature: onsets compared as
// multisets of {pitch, duration}, nothing extra inside the window). For
// every subset of the three singers and every phase (relative to B), which
// gates can open? Each gate must open for exactly its intended states.
const multimap = () => new Map();
const push = (map, beat, v) => {
  if (!map.has(beat)) map.set(beat, []);
  map.get(beat).push(v);
};
const heardTimeline = (singers) => {
  const byBeat = multimap();
  singers.forEach(({ song, phase }) => {
    for (let loop = -1; loop * lenOf(song) < 130; loop += 1) {
      onsetsOf(song, phase + loop * lenOf(song)).forEach((o) =>
        push(byBeat, o.beat, `${o.pitch}:${o.dur}`)
      );
    }
  });
  return byBeat;
};
const targetOf = (song) => {
  const byBeat = multimap();
  voicesOf(song).forEach((v) =>
    onsetsOf(v).forEach((o) => push(byBeat, o.beat, `${o.pitch}:${o.dur}`))
  );
  return byBeat;
};
const same = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const opens = (gateSong, singers) => {
  const heard = heardTimeline(singers);
  const target = targetOf(gateSong);
  for (let anchor = 48; anchor < 96; anchor += 0.5) {
    let ok = true;
    for (let t = 0; t < 24 && ok; t += 0.5) {
      if (!same(target.get(t) || [], heard.get(anchor + t) || [])) ok = false;
    }
    if (ok) return true;
  }
  return false;
};
const [B, C, D] = CREATURES;
const solutions = { 'round-g1': [], 'round-g2': [], [EXIT_GATE_ID]: [] };
// B at phase 0 (only relative phase matters) or absorbed; C, D on any beat or absorbed
const phasesC = [null, ...Array.from({ length: 24 }, (_, i) => i)];
const phasesD = [null, ...Array.from({ length: 8 }, (_, i) => i)];
[0, null].forEach((pb) =>
  phasesC.forEach((pc) =>
    phasesD.forEach((pd) => {
      const singers = [];
      if (pb !== null) singers.push({ song: B.song, phase: pb });
      if (pc !== null) singers.push({ song: C.song, phase: pc });
      if (pd !== null) singers.push({ song: D.song, phase: pd });
      if (!singers.length) return;
      GATES.forEach((g) => {
        if (opens(g.song, singers))
          solutions[g.id].push(`B${pb ?? '-'} C${pc ?? '-'} D${pd ?? '-'}`);
      });
    })
  )
);
const expect = {
  // one twin alone (B, or C at any phase with B absorbed), no ground
  'round-g1': (s) => /^B0 C- D-$|^B- C\d+ D-$/.test(s),
  // exactly one twin + the ground in step with that twin's phrases (mod 8)
  'round-g2': (s) => {
    const m = s.match(/^B(\d|-) C(\d+|-) D(\d)$/);
    if (!m || (m[1] === '-') === (m[2] === '-')) return false;
    const twin = m[1] !== '-' ? 0 : Number(m[2]);
    return Number(m[3]) === twin % 8;
  },
  // both twins two (or four) bars apart, the ground silent
  [EXIT_GATE_ID]: (s) => /^B0 C(8|16) D-$/.test(s),
};
Object.entries(solutions).forEach(([id, list]) => {
  const unexpected = list.filter((s) => !expect[id](s));
  check(
    `${id} opens only in its intended states`,
    list.length && !unexpected.length,
    `${list.length} states; unexpected: ${unexpected.join(' | ') || 'none'}`
  );
});
check(
  'the round (G3) opens for exactly C two or four bars behind B, no ground',
  solutions[EXIT_GATE_ID].join() === 'B0 C8 D-,B0 C16 D-',
  solutions[EXIT_GATE_ID].join()
);
check(
  'G3 never opens while the ground sings',
  solutions[EXIT_GATE_ID].every((s) => s.endsWith('D-'))
);
check(
  'nothing opens at load (all three in phase)',
  Object.values(solutions).every((l) => !l.includes('B0 C0 D0'))
);

// 4. Geometry.
const tileSet = new Set();
tiles.forEach((t) => {
  for (let x = t.x1; x <= t.x2; x += 1)
    for (let z = t.z1; z <= t.z2; z += 1) tileSet.add(`${x},${z}`);
});
const walkable = new Set([...tileSet].filter((k) => !walls.has(k)));
check(
  'every wall, gate, creature and the spawn stands on a tile (validator rule 2)',
  [...entities.map((en) => `${en.position.x},${en.position.z}`), `${SPAWN.x},${SPAWN.z}`].every(
    (k) => tileSet.has(k)
  )
);
const roomCells = new Set();
Object.values(ROOMS).forEach((r) => {
  for (let x = r.x1; x <= r.x2; x += 1)
    for (let z = r.z1; z <= r.z2; z += 1) roomCells.add(`${x},${z}`);
});
const gateCells = new Set(GATES.map((g) => `${g.x},${g.z}`));
check(
  'walkable floor = the three rooms + the gate cells (walls cover their tiles)',
  walkable.size === roomCells.size + gateCells.size &&
    [...walkable].every((k) => roomCells.has(k) || gateCells.has(k))
);
check(
  'the SW quadrant is void',
  [...tileSet].every((k) => {
    const [x, z] = k.split(',').map(Number);
    return !(x < 0 && z > 0);
  })
);
check(
  'the gap between NE and SE has no floor and no wall',
  GAP.every(([x, z]) => !tileSet.has(`${x},${z}`) && !walls.has(`${x},${z}`))
);
const roomExtremes = Object.values(ROOMS).flatMap((r) => {
  const lo = (c) => c * WORLD_SCALE - WORLD_SCALE / 2 + CREATURE_RADIUS;
  const hi = (c) => c * WORLD_SCALE + WORLD_SCALE / 2 - CREATURE_RADIUS;
  return [
    [lo(r.x1), lo(r.z1)],
    [hi(r.x2), lo(r.z1)],
    [lo(r.x1), hi(r.z2)],
    [hi(r.x2), hi(r.z2)],
  ];
});
let worst = 0;
GATES.forEach((g) =>
  roomExtremes.forEach(([x, z]) => {
    worst = Math.max(worst, Math.hypot(x - g.x * WORLD_SCALE, z - g.z * WORLD_SCALE));
  })
);
check(
  'every creature anywhere reaches every gate',
  worst <= RANGE,
  `${worst.toFixed(2)} <= ${RANGE}`
);
// the pole across the gap: from anywhere in SE's north row, the far side of NE is in reach
const reachAcross = Math.hypot(
  3 * WORLD_SCALE - 1 * WORLD_SCALE,
  -3 * WORLD_SCALE - 1 * WORLD_SCALE
);
check(
  'the pole reaches NE from SE across the gap (range/2)',
  RANGE / 2 >= Math.hypot(2 * WORLD_SCALE, 2 * WORLD_SCALE + WORLD_SCALE),
  `${(RANGE / 2).toFixed(1)} vs ${reachAcross.toFixed(1)} corner to corner`
);
CREATURES.forEach((c) =>
  check(`${c.name} starts in NW`, walkable.has(`${c.x},${c.z}`) && c.x < 0 && c.z < 0)
);
GATES.forEach((g) => {
  const ns = [`${g.x},${g.z - 1}`, `${g.x},${g.z + 1}`];
  const ew = [`${g.x - 1},${g.z}`, `${g.x + 1},${g.z}`];
  const blocked = (ks) => ks.every((k) => !walkable.has(k));
  const axisOk = blocked(ns)
    ? ['east', 'west'].includes(g.facing)
    : blocked(ew) && ['north', 'south'].includes(g.facing);
  check(`${g.id} closes its wall line, facing along its passage`, axisOk, g.facing);
});
const reach = (fromKey, blocked) => {
  const seen = new Set([fromKey]);
  const todo = [fromKey];
  while (todo.length) {
    const [x, z] = todo.pop().split(',').map(Number);
    [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].forEach(([dx, dz]) => {
      const k = `${x + dx},${z + dz}`;
      if (walkable.has(k) && !blocked.has(k) && !seen.has(k)) {
        seen.add(k);
        todo.push(k);
      }
    });
  }
  return seen;
};
const roomsReached = (blocked) => {
  const seen = reach('2,-2', blocked);
  return ['NW', 'SE'].filter((r) => seen.has(r === 'NW' ? '-2,-2' : '2,2'));
};
check('NE joins NW and SE only through gates', roomsReached(gateCells).length === 0);
check(
  'all rooms reachable through the gates',
  reach(`${SPAWN.x},${SPAWN.z}`, new Set()).size === walkable.size
);

const failed = checks.filter((c) => !c.ok);

/** The solved state on a quarter grid: each twin's phrase and note, D silent */
function table() {
  const rows = [];
  const lead = gridOf(T, 0, 24);
  const foll = gridOf(T, 8, 24);
  const ground = gridOf(N, 0, 24);
  for (let i = 0; i < 48; i += 2) {
    const b = i / 2;
    const ph = (grid, phase) => 'XYZ'[Math.floor(((((b - phase) % 24) + 24) % 24) / 8)];
    const cell = (s) => (s ? `${s.on ? '' : '~'}${nameOf(s.m)}` : '-');
    const iv = lead[i] && foll[i] ? Math.abs(lead[i].m - foll[i].m) % 12 : null;
    rows.push(
      `${String(b).padStart(2)} | B ${ph(lead, 0)} ${cell(lead[i]).padEnd(5)} | C ${ph(
        foll,
        8
      )} ${cell(foll[i]).padEnd(5)} | ${
        iv === null ? '  ' : String(iv).padStart(2)
      } | (ground in room 2: ${cell(ground[i])})`
    );
  }
  return rows.join('\n');
}

if (require.main === module) {
  checks.forEach((c) =>
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  ${c.detail !== '' ? `(${c.detail})` : ''}`)
  );
  if (process.argv.includes('--table')) console.log(`\n${table()}\n`);
  if (failed.length) {
    console.error(`\n${failed.length} constraint(s) FAILED: not writing the puzzle.`);
    process.exit(1);
  }
  const out = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!out) {
    console.error('usage: node puzzles/gen-the-round.js <out.json> [--table]');
    process.exit(1);
  }
  fs.writeFileSync(out, `${JSON.stringify(puzzle, null, 2)}\n`);
  console.log(
    `\nwrote ${out} (${entities.length} entities): all ${checks.length} constraints pass`
  );
} else if (failed.length) {
  throw new Error(`gen-the-round: ${failed.map((c) => c.name).join('; ')}`);
}

module.exports = { puzzle, EXIT_GATE_ID, EXIT_SONG, GROUND };
