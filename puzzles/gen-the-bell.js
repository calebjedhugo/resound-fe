// Generates the level `the-bell` (The Answering Bell), the second area of the
// network the-round -> the-bell -> the-bell-coda, and its tiny coda.
//
// THE IDEA: a bell you can never touch, and a canon it can only FOLLOW.
//   The Round taught "the same voice, LATER": you let a twin out two bars
//   behind the one left singing, and the ground bass was the noise that had
//   to go. Here both lessons turn over.
//   * The bell (B) floats on a one-cell island in the middle of a pit,
//     visible from everywhere and out of the pole's reach from everywhere.
//     It sings three phrases and is silent for one (32 beats). Its first
//     phrase is The Round's opening phrase X, at The Round's pitch.
//   * Q, on the ledge, sings the bell's tune an octave LOWER with a fourth
//     phrase of its own. At load they start together: parallel octaves, a
//     doubled voice, and both doors flash (The Round's first lesson, heard).
//   * The first door (`bell-echo`) wants the bell as Q's ECHO: Q gives each
//     phrase first and the bell answers it, an octave up, two bars later.
//     The bell cannot be moved, so Q must lead; on a loop, entering BEFORE a
//     fixed voice means entering in its silence. Applying The Round's lesson
//     (Q two bars after the bell) makes the bell the leader instead: a
//     different canon, and the door flashes. Let Q out on the downbeat the
//     bell falls silent, and the bell answers you.
//   * The last door (`bell-final`) wants that canon AND the ground: the bass
//     you carried out of The Round (D, the only way through its exit) is the
//     key. Let it out past the first door, on a phrase, and the whole piece
//     sounds; the first door shuts behind you as the bass enters (it hears a
//     voice its song does not have), the way The Round's doors did.
//
// MUSIC: D major, 4/4, 120 bpm, The Round's harmonic pattern on every
// two-bar phrase, | I I6 IV6 ii | V . (breath) | (its V7 sung here as a
// plain V: see the consonance rule below), the same half-note breath in
// every voice: everything any gate hears falls silent together for two
// beats in eight (so a wrong voice flashes every phrase, and a gate re-arms).
//   Q (range 19, interval 32), tenor register:
//     q1 F#4. E4 D4 B3 | C#4 (h)          (The Round's X, an octave down)
//     q2 D4 (h) G4 F#4 (8ths) G4 | E4 (h)
//     q3 F#4 G4 (8ths) A4 D4 E4 | C#4 E4
//     q4 D4 (h) F#4 G4 | A4 (h)        (beat 2 a vi: q4 is never paired)
//   B, the bell (range 16, interval 32): q1 q2 q3 an octave up, then a
//     two-bar rest. So its song opens with The Round's X at pitch.
//   D, the ground (The Round's, carried in): D3 F#3 B2 E3 | A2 (h) | breath.
//   Solved (Q's q1 in the bell's silence): | q1 | q2+B1 | q3+B2 | q4+B3 |:
//   Q alone over the bass, then each phrase answered an octave up while Q
//   goes on. Every leading tone C# goes to D in its own voice and octave
//   across the breath; the bell's last note (E5) needs nothing; every strong
//   beat with three voices has its chord's third; no parallel fifths or
//   octaves, no seconds/sevenths of a semitone, no crossings, loop seams
//   included. And Q is CONSONANT (3rds, 6ths, perfect intervals) with the
//   bell and the bass on every eighth but two passing notes, so their sound
//   only ever pulls Q (a creature moves while it sings, toward consonance,
//   away from dissonance): let out at the jetty's head, it settles against
//   the echo door's face and stays (all checked below, the drift in the sims).
//   `bell-echo` = { bell: 2 bars rest + B1 B2 B3, voice: q1..q4 } (32 beats,
//   written from Q's entry: the score shows the bell coming in second).
//   `bell-final` = the same canon written from the bell's entry (bell:
//   B1 B2 B3 + rest, voice: q2 q3 q4 q1) + { ground: N x4 }, so its take
//   starts where all three voices sound (bar 1 of its score has all three,
//   and D let out at the first breath is heard as a start, not as a wrong
//   note mid-take); a DOOR to `the-bell-coda`,
//   whose face `coda` carries the same song and `ending: true`.
//
// LAYOUT (grid cells, x east, z south, north = -z; one storey, NO walls:
// every edge is a cliff, so the bell is in view from every spot):
//   The pit: x,z -3..3, empty but for the bell's island (0,0).
//   The jetty (R1): x -5..-4, z 3..10, down the pit's west side.
//     `bell-entry` (-4,11) at its foot (the door from The Round; you come out
//     walking north, the bell ahead on your right). Q starts at (-5,3), at
//     the jetty's head.
//   `bell-echo` (-4,2): one cell of bank between the pit and the void.
//   The landing (R2): x -5..-4, z 1. `bell-final` (-4,0) north of it, the
//     bank's last cell, level with the bell.
//
// WHY EVERY ELEMENT IS REQUIRED:
//   * B: the fixed voice both doors share. On its island (all 8 neighbours
//     void) it is never more than 16 from either door and never within the
//     pole's 8 of any spot a player can stand (the bank's edge is 10.5 out,
//     9.4 from the bell's farthest drift). Never within 16 of bell-entry, so
//     it cannot jam The Round's exit.
//   * Q: the leader. Range 19: from the jetty's head (and the echo door's
//     face, where the bell's pull takes it) it reaches both doors; never
//     bell-entry from its start (24) or its resting place (23+).
//   * D: the ground, required by `bell-final` and only by it.
//   * `bell-echo`: proves the canon before the bass comes in, and keeps the
//     bass out until then: let out before it, D jams it, so D's place is
//     past it, where it shuts the door behind you.
//   * The jetty's length: The Round's twins sing within 2.4 of round-exit,
//     heard through the open door; both doors here sit 27+ from bell-entry
//     (> 22 + 2.4), so they never hear The Round, and nothing on the landing
//     (D included, range 22) reaches bell-entry (28.5+): the way back stays
//     open through the whole solution. It runs straight along the pit
//     because a creature the bell pulls slides along a cliff toward the
//     point nearest the bell: on this jetty that point is the echo door,
//     never the door you came in by.
//   * The coda (`the-bell-coda`): `bell-final` is a door; its far face
//     `coda` carries its song and `ending: true`, so walking into the held
//     final door ends the demo. Nothing sings there.
//
// NEVER SOFT-LOCKS: Q and D stay absorbable from where they can be (the
// void beside the echo door is open to the pole, so Q can even be taken
// from the landing and let out there); any wrong release is undone by
// absorbing again; with Q and D both singing correctly from the landing the
// final door opens, so a player past the echo door can always finish;
// absorbing D (on the landing) reopens the echo door behind them. Q let out
// far down the jetty (4+ cells from the echo door, by the door you came in
// by) is out of the bell's pull: it jams bell-entry (which flashes) and,
// past 6 cells, the final door no longer hears it; absorbing it undoes both.
//
// Edit this generator and rerun; do NOT hand-edit the level in the editor:
//   node puzzles/gen-the-bell.js /tmp/bell && node scripts/puzzles.mjs import
//     /tmp/bell/the-bell.json /tmp/bell/the-bell-coda.json
// `--table` also prints the solved state beat by beat. require()d, it writes
// nothing and exports { puzzle, coda, ... }.
const fs = require('fs');
const path = require('path');
const ROUND_GEN = require('./gen-the-round');

const WORLD_SCALE = 3;
const CREATURE_RADIUS = 0.9;
const PLAYER_RADIUS = 0.4;
const TEMPO = 120;
const KEY = 'D';
const ROUND_RANGE = 22; // every Round creature
const { EXIT_SONG, EXIT_GATE_ID, GROUND, puzzle: ROUND } = ROUND_GEN;

// --- music ---------------------------------------------------------------
const n = (pitch, length, dotted) => (dotted ? { pitch, length, dotted: true } : { pitch, length });
const q = (p) => n(p, '1/4');
const e = (p) => n(p, '1/8');
const dq = (p) => n(p, '1/4', true);
const h = (p) => n(p, '1/2');
const rest = (length) => ({ length });
const BREATH = rest('1/2');
const up = (phrase) =>
  phrase.map((x) => {
    if (!x.pitch) return { ...x };
    const [, l, oct] = x.pitch.match(/^([A-G]#?)(\d)$/);
    return { ...x, pitch: `${l}${Number(oct) + 1}` };
  });

const Q1 = [dq('F#4'), e('E4'), q('D4'), q('B3'), h('C#4'), BREATH];
const Q2 = [h('D4'), e('G4'), e('F#4'), q('G4'), h('E4'), BREATH];
const Q3 = [e('F#4'), e('G4'), q('A4'), q('D4'), q('E4'), q('C#4'), q('E4'), BREATH];
const Q4 = [h('D4'), q('F#4'), q('G4'), h('A4'), BREATH];
const QSONG = [...Q1, ...Q2, ...Q3, ...Q4];
const B1 = up(Q1);
const B2 = up(Q2);
const B3 = up(Q3);
const SILENT = [rest('1/1'), rest('1/1')]; // the bell's silent phrase
const BSONG = [...B1, ...B2, ...B3, ...SILENT];
const N = GROUND.song;
const ROUND_X = ROUND_GEN.puzzle.entities
  .find((en) => en.type === 'creature')
  .data.song.slice(0, 6);

const clone = (v) => JSON.parse(JSON.stringify(v));
const ECHO_SONG = {
  voices: [
    { id: 'bell', clef: 'treble', notes: clone([...SILENT, ...B1, ...B2, ...B3]) },
    { id: 'voice', clef: 'treble', notes: clone(QSONG) },
  ],
  staffGroups: [{ type: 'brace', voiceIds: ['bell', 'voice'] }],
};
const FINAL_SONG = {
  voices: [
    { id: 'bell', clef: 'treble', notes: clone([...B1, ...B2, ...B3, ...SILENT]) },
    { id: 'voice', clef: 'treble', notes: clone([...Q2, ...Q3, ...Q4, ...Q1]) },
    { id: 'ground', clef: 'bass', notes: clone([...N, ...N, ...N, ...N]) },
  ],
  staffGroups: [{ type: 'brace', voiceIds: ['bell', 'voice', 'ground'] }],
};

// --- layout (grid cells) ----------------------------------------------------
const PIT = 3; // the pit: |x|,|z| <= 3, empty but for the island
const ISLAND = { x: 0, z: 0 };
const LEDGE = [{ x1: -5, z1: 3, x2: -4, z2: 10 }]; // the jetty down the pit's west side
const TERRACE = { x1: -5, z1: 3, x2: -4, z2: 4 }; // its head, by the echo door
const LANDING = { x1: -5, z1: 1, x2: -4, z2: 1 };
const GATES = {
  entry: {
    id: 'bell-entry',
    x: -4,
    z: 11,
    facing: 'south',
    song: EXIT_SONG,
    link: { puzzleId: 'the-round', gateId: EXIT_GATE_ID },
  },
  echo: { id: 'bell-echo', x: -4, z: 2, facing: 'north', song: ECHO_SONG },
  final: {
    id: 'bell-final',
    x: -4,
    z: 0,
    facing: 'north',
    song: FINAL_SONG,
    link: { puzzleId: 'the-bell-coda', gateId: 'coda' },
  },
};
const BELL = { name: 'B', x: ISLAND.x, z: ISLAND.z, song: BSONG, range: 16, interval: 32 };
const VOICE = { name: 'Q', x: -5, z: 3, song: QSONG, range: 19, interval: 32 };
const CREATURES = [BELL, VOICE];
const SPAWN = { x: -4, y: 0, z: 10, facing: 'north' };

const rects = [
  { x1: ISLAND.x, z1: ISLAND.z, x2: ISLAND.x, z2: ISLAND.z },
  ...LEDGE,
  LANDING,
  ...Object.values(GATES).map((g) => ({ x1: g.x, z1: g.z, x2: g.x, z2: g.z })),
];
const tiles = rects.map((r) => ({ elevation: 0, ...r }));

const entities = [];
CREATURES.forEach((c) =>
  entities.push({
    type: 'creature',
    position: { x: c.x, y: 0, z: c.z },
    data: { song: clone(c.song), interval: c.interval, audibleRange: c.range },
  })
);
Object.values(GATES).forEach((g) => {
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

const puzzle = {
  id: 'the-bell',
  name: 'The Answering Bell',
  difficulty: 3,
  tempo: TEMPO,
  keySignature: KEY,
  timeSignature: [4, 4],
  teaches: [],
  playerStart: SPAWN,
  tiles,
  entities,
};

// The coda: the far face of the final door. A small room; nothing sings.
const coda = {
  id: 'the-bell-coda',
  name: 'Coda',
  difficulty: 1,
  tempo: TEMPO,
  keySignature: KEY,
  timeSignature: [4, 4],
  teaches: [],
  playerStart: { x: 0, y: 0, z: -2, facing: 'north' },
  tiles: [
    { elevation: 0, x1: -1, z1: -3, x2: 1, z2: -1 },
    { elevation: 0, x1: 0, z1: 0, x2: 0, z2: 0 },
  ],
  entities: [
    {
      type: 'gate',
      id: 'coda',
      facing: 'north',
      ending: true,
      position: { x: 0, y: 0, z: 0 },
      song: clone(FINAL_SONG),
      link: { puzzleId: 'the-bell', gateId: GATES.final.id },
    },
  ],
};

// ---------------------------------------------------------------------------
// Constraint checker: prove the design before it reaches the game.
// ---------------------------------------------------------------------------
const NOTE_MAP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midi = (p) => {
  const [, l, acc, oct] = p.match(/^([A-G])([#b]?)(\d)$/);
  return NOTE_MAP[l] + ({ '#': 1, b: -1 }[acc] || 0) + (Number(oct) + 1) * 12;
};
const PCS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nameOf = (m) => `${PCS[m % 12]}${Math.floor(m / 12) - 1}`;
const beatsOf = (note) =>
  ({ '1/1': 4, '1/2': 2, '1/4': 1, '1/8': 0.5 })[note.length] * (note.dotted ? 1.5 : 1);
const lenOf = (song) => song.reduce((s, note) => s + beatsOf(note), 0);
const voicesOf = (song) => (Array.isArray(song) ? [song] : song.voices.map((v) => v.notes));
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const W = (c) => ({ x: c.x * WORLD_SCALE, z: c.z * WORLD_SCALE });
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// 1. Lengths and links.
[
  ['q1', Q1],
  ['q2', Q2],
  ['q3', Q3],
  ['q4', Q4],
].forEach(([label, ph]) => {
  check(`${label} is two bars`, lenOf(ph) === 8, lenOf(ph));
  check(
    `${label} ends with the half-note breath`,
    !ph[ph.length - 1].pitch && beatsOf(ph[ph.length - 1]) === 2
  );
});
CREATURES.forEach((c) =>
  check(
    `${c.name} sings back to back (32 beats, interval 32)`,
    lenOf(c.song) === 32 && c.interval === 32
  )
);
[ECHO_SONG, FINAL_SONG].forEach((s, i) =>
  voicesOf(s).forEach((v, j) =>
    check(`${['bell-echo', 'bell-final'][i]} voice ${j} is 32 beats`, lenOf(v) === 32, lenOf(v))
  )
);
check(
  "the ground is The Round's D (8 beats, interval 8, range 22)",
  lenOf(N) === 8 && GROUND.interval === 8 && GROUND.audibleRange === ROUND_RANGE
);
check(
  "the coda carries bell-final's song, ending: true",
  JSON.stringify(coda.entities[0].song) === JSON.stringify(FINAL_SONG) && coda.entities[0].ending
);
check(
  "bell-entry carries The Round's exit song, linked back",
  JSON.stringify(GATES.entry.song) === JSON.stringify(EXIT_SONG) &&
    ROUND.entities.some(
      (en) =>
        en.id === EXIT_GATE_ID &&
        en.link &&
        en.link.puzzleId === 'the-bell' &&
        en.link.gateId === 'bell-entry'
    )
);
check(
  'tempo and key match The Round',
  ROUND.tempo === TEMPO && ROUND.keySignature === KEY,
  `${ROUND.tempo} ${ROUND.keySignature}`
);
check(
  "the bell's first phrase is The Round's X at pitch",
  JSON.stringify(B1) === JSON.stringify(ROUND_X),
  B1.map((x) => x.pitch || '-').join(' ')
);
check("Q's first phrase is X an octave down", JSON.stringify(up(Q1)) === JSON.stringify(ROUND_X));

// Eighth grid of a looping song, phase in beats, over `beats`
const gridOf = (song, phase, beats) => {
  const one = [];
  song.forEach((note) => {
    for (let i = 0; i < beatsOf(note) * 2; i += 1)
      one.push(note.pitch ? { m: midi(note.pitch), on: i === 0 } : null);
  });
  const len = one.length;
  return Array.from({ length: beats * 2 }, (_, i) => one[(((i - phase * 2) % len) + len) % len]);
};
const QLEAD = 24; // the solution: Q's song starts 24 beats after the bell's (in its silence)
// States the level can hold for long, bell at phase 0 (only relative phase matters)
const SOLVED = {
  bell: gridOf(BSONG, 0, 32),
  voice: gridOf(QSONG, QLEAD, 32),
  ground: gridOf(N, 0, 32),
};

// 2. Harmony: every voice's beats on the pattern I I IV IV/ii V7 V7.
const HARMONY = [
  [2, 6, 9],
  [2, 6, 9],
  [7, 11, 2],
  [4, 7, 11, 2],
  [9, 1, 4, 7],
  [9, 1, 4, 7],
];
// The one exception: q4's beat 2 (F#4, a vi over the ground's B2). q4 is
// the only phrase never paired with another phrase of the tune (the bell
// drops it), so the round's shared pattern does not bind it there.
const Q4_BEAT2 = 24 + 2; // in Q's own song
const offChord = [];
[QSONG, BSONG, N].forEach((song, k) =>
  gridOf(song, 0, lenOf(song)).forEach((s, i) => {
    const t = (i / 2) % 8;
    if (k === 0 && i / 2 === Q4_BEAT2) return;
    if (s && i % 2 === 0 && t < 6 && !HARMONY[t].includes(s.m % 12))
      offChord.push(`${'QBN'[k]}@${i / 2}`);
  })
);
check(
  'every beat of every voice is on the pattern I I IV IV/ii V7 V7',
  !offChord.length,
  offChord.join(' ')
);

// 3. Voice leading of the solved state on the eighth grid, loop seam included.
const NAMES = ['U', 'm2', 'M2', 'm3', 'M3', 'P4', 'TT', 'P5', 'm6', 'M6', 'm7', 'M7'];
function faults(vs, exempt = new Set()) {
  // vs: [{n, g}] high to low
  const L = vs[0].g.length;
  const out = [];
  for (let a = 0; a < vs.length; a += 1) {
    for (let b = a + 1; b < vs.length; b += 1) {
      const A = vs[a].g;
      const B = vs[b].g;
      for (let i = 0; i < L; i += 1) {
        const j = (i + 1) % L;
        if (!A[i] || !B[i]) continue; // eslint-disable-line no-continue
        const iv = (A[i].m - B[i].m) % 12;
        if (A[i].m <= B[i].m) out.push(`${vs[a].n}<=${vs[b].n}@${i / 2}`);
        if (iv === 1 || iv === 11) out.push(`${NAMES[iv]} ${vs[a].n}/${vs[b].n}@${i / 2}`);
        if (A[j] && B[j] && A[j].m !== A[i].m && B[j].m !== B[i].m) {
          const iv1 = (A[j].m - B[j].m) % 12;
          if (iv === iv1 && (iv === 0 || iv === 7))
            out.push(`par ${NAMES[iv]} ${vs[a].n}/${vs[b].n}->${j / 2}`);
        }
      }
    }
  }
  // strong beats with three voices carry their chord's third (I: F#, IV6: G root, V7: C#)
  for (let i = 0; i < L; i += 2) {
    const t = (i / 2) % 8;
    const need = { 0: 6, 2: 7, 4: 1 }[t];
    if (need === undefined || exempt.has(i / 2)) continue; // eslint-disable-line no-continue
    const sounding = vs.filter((v) => v.g[i]);
    if (sounding.length === 3 && !sounding.some((v) => v.g[i].m % 12 === need))
      out.push(`no ${PCS[need]}@${i / 2}`);
  }
  return out;
}
const solvedVoices = [
  { n: 'bell', g: SOLVED.bell },
  { n: 'Q', g: SOLVED.voice },
  { n: 'D', g: SOLVED.ground },
];
const Q4_EXEMPT = new Set([(Q4_BEAT2 + QLEAD) % 32]);
const solvedFaults = faults(solvedVoices, Q4_EXEMPT);
check(
  'the solved canon over the ground: clean voice leading (eighth grid, seams)',
  !solvedFaults.length,
  solvedFaults.join('; ') || 'clean'
);
const echoFaults = faults(solvedVoices.slice(0, 2), Q4_EXEMPT);
check('the canon alone (bell-echo): clean', !echoFaults.length, echoFaults.join('; ') || 'clean');
// resolutions in each voice's own line: C# -> D up a semitone, G -> F# down one,
// across every breath; the bell's last note before its silence is stable
const lineEnds = (song) => {
  const pitched = song.filter((x) => x.pitch).map((x) => midi(x.pitch));
  const ends = [];
  let last = null;
  song.forEach((x, k) => {
    if (x.pitch) last = midi(x.pitch);
    else if (last !== null && beatsOf(x) >= 2) {
      const next = song.slice(k + 1).find((y) => y.pitch);
      ends.push([last, next ? midi(next.pitch) : pitched[0]]);
      last = null;
    }
  });
  return ends;
};
const badRes = [];
[
  ['Q', QSONG],
  ['bell', [...B1, ...B2, ...B3]],
].forEach(([nm, song]) =>
  lineEnds(song).forEach(([a, b], k, all) => {
    if (nm === 'bell' && k === all.length - 1) return; // into its silence
    if (a % 12 === 1 && b !== a + 1) badRes.push(`${nm} ${nameOf(a)}->${nameOf(b)}`);
    if (a % 12 === 7 && b !== a - 1) badRes.push(`${nm} ${nameOf(a)}->${nameOf(b)}`);
  })
);
const bellLast = midi(B3.filter((x) => x.pitch).pop().pitch);
const DISSONANT = [1, 2, 6, 10, 11];
const pushes = [];
for (let i = 0; i < 64; i += 1) {
  const qn = SOLVED.voice[i];
  if (!qn) continue; // eslint-disable-line no-continue
  [
    ['bell', SOLVED.bell[i]],
    ['D', SOLVED.ground[i]],
  ].forEach(([nm, o]) => {
    if (o && DISSONANT.includes((((qn.m - o.m) % 12) + 12) % 12)) pushes.push(`${nm}@${i / 2}`);
  });
}
check(
  'the solved state only pulls Q: dissonant with the bell or the bass on <= 2 eighths of 64',
  pushes.length <= 2,
  pushes.join(' ')
);
check(
  'leading tones and sevenths resolve in their own voice and octave',
  !badRes.length,
  badRes.join(' ')
);
check(
  "the bell's last note before its silence needs no resolution",
  ![1, 7].includes(bellLast % 12),
  nameOf(bellLast)
);

// 4. The matching model (phraseMatching in miniature: onsets as multisets of
// {pitch, duration}, nothing extra in the window). The bell is fixed at
// phase 0 and always sings (unreachable); Q on any beat of 32 or held; D on
// any beat of 8 or held.
const multimap = () => new Map();
const push = (map, beat, v) => {
  if (!map.has(beat)) map.set(beat, []);
  map.get(beat).push(v);
};
const onsetsOf = (song, phase = 0) => {
  let t = phase;
  const out = [];
  song.forEach((note) => {
    if (note.pitch) out.push({ beat: t, pitch: note.pitch, dur: beatsOf(note) });
    t += beatsOf(note);
  });
  return out;
};
const heardTimeline = (singers) => {
  const byBeat = multimap();
  singers.forEach(({ song, phase }) => {
    for (let loop = -1; loop * lenOf(song) < 200; loop += 1) {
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
  const L = lenOf(voicesOf(gateSong)[0]);
  for (let anchor = 64; anchor < 128; anchor += 0.5) {
    let ok = true;
    for (let t = 0; t < L && ok; t += 0.5)
      if (!same(target.get(t) || [], heard.get(anchor + t) || [])) ok = false;
    if (ok) return true;
  }
  return false;
};
const sols = { echo: [], final: [] };
for (let pq = -1; pq < 32; pq += 1) {
  for (let pd = -1; pd < 8; pd += 1) {
    const singers = [{ song: BSONG, phase: 0 }];
    if (pq >= 0) singers.push({ song: QSONG, phase: pq });
    if (pd >= 0) singers.push({ song: N, phase: pd });
    const tag = `Q${pq < 0 ? '-' : pq} D${pd < 0 ? '-' : pd}`;
    if (opens(ECHO_SONG, singers)) sols.echo.push(tag);
    if (opens(FINAL_SONG, singers)) sols.final.push(tag);
  }
}
check(
  "bell-echo opens for exactly Q in the bell's silence (+24), no ground",
  sols.echo.join() === `Q${QLEAD} D-`,
  sols.echo.join() || 'none'
);
check(
  'bell-final opens for exactly that canon over the ground on a phrase',
  sols.final.join() === `Q${QLEAD} D0`,
  sols.final.join() || 'none'
);
check(
  'nothing opens at load (Q with the bell, D in the pole)',
  !sols.echo.includes('Q0 D-') && !sols.final.includes('Q0 D-')
);
// what the wrong phrase offsets sound like (faults heard), and that every
// phrase-aligned state keeps the shared breath (so wrong voices flash)
const wrongReport = [0, 8, 16].map((pq) => {
  const f = faults([
    { n: 'bell', g: gridOf(BSONG, 0, 32) },
    { n: 'Q', g: gridOf(QSONG, pq, 32) },
    { n: 'D', g: gridOf(N, 0, 32) },
  ]);
  return `+${pq}: ${f.length}`;
});
check(
  'every wrong phrase offset of Q is audibly worse (faults > 0)',
  wrongReport.every((s) => !s.endsWith(': 0')),
  wrongReport.join(', ')
);
const breathGaps = [];
[0, 8, 16, 24].forEach((pq) => {
  const vs = [gridOf(BSONG, 0, 32), gridOf(QSONG, pq, 32), gridOf(N, 0, 32)];
  for (let block = 0; block < 64; block += 16) {
    let run = 0;
    let best = 0;
    for (let i = block; i < block + 16; i += 1) {
      run = vs.every((v) => !v[i]) ? run + 1 : 0;
      best = Math.max(best, run);
    }
    if (best <= 2) breathGaps.push(`Q+${pq}@${block / 2}`);
  }
});
check(
  'every phrase-aligned state breathes together (> 1 beat) every 8 beats',
  !breathGaps.length,
  breathGaps.join(' ')
);

// 5. Geometry.
const tileSet = new Set();
tiles.forEach((t) => {
  for (let x = t.x1; x <= t.x2; x += 1)
    for (let z = t.z1; z <= t.z2; z += 1) tileSet.add(`${x},${z}`);
});
const gateCells = new Set(Object.values(GATES).map((g) => `${g.x},${g.z}`));
const walkable = new Set(
  [...tileSet].filter((k) => !gateCells.has(k) && k !== `${ISLAND.x},${ISLAND.z}`)
);
const cellsOf = (r) => {
  const out = [];
  for (let x = r.x1; x <= r.x2; x += 1) for (let z = r.z1; z <= r.z2; z += 1) out.push(`${x},${z}`);
  return out;
};
check(
  'every gate, creature and the spawn stands on a tile (validator rule 2)',
  [...entities.map((en) => `${en.position.x},${en.position.z}`), `${SPAWN.x},${SPAWN.z}`].every(
    (k) => tileSet.has(k)
  )
);
check(
  'the pit is empty but for the island',
  [...tileSet].every((k) => {
    const [x, z] = k.split(',').map(Number);
    return Math.max(Math.abs(x), Math.abs(z)) > PIT || (x === ISLAND.x && z === ISLAND.z);
  })
);
// the bell's centre stays inside its island cell (a cliff stops a creature's centre)
const bellSpots = [];
for (let dx = -1.5; dx <= 1.5; dx += 0.5)
  for (let dz = -1.5; dz <= 1.5; dz += 0.5) bellSpots.push({ x: dx, z: dz });
// where a player can stand: inside walkable cells, PLAYER_RADIUS off a cliff
const standSpots = [];
walkable.forEach((k) => {
  const [cx, cz] = k.split(',').map(Number);
  for (let fx = -1; fx <= 1; fx += 0.25) {
    for (let fz = -1; fz <= 1; fz += 0.25) {
      const p = {
        x: cx * WORLD_SCALE + fx * (1.5 - PLAYER_RADIUS),
        z: cz * WORLD_SCALE + fz * (1.5 - PLAYER_RADIUS),
      };
      standSpots.push(p);
    }
  }
});
const minToBell = Math.min(...standSpots.flatMap((p) => bellSpots.map((b) => dist(p, b))));
check(
  'the bell is beyond the pole from every standing spot',
  minToBell > BELL.range * 0.5 + 0.5,
  `${minToBell.toFixed(2)} > ${(BELL.range * 0.5).toFixed(1)} + 0.5`
);
const maxBell = (g) => Math.max(...bellSpots.map((b) => dist(b, W(g))));
const minBell = (g) => Math.min(...bellSpots.map((b) => dist(b, W(g))));
check(
  'the bell reaches both doors from anywhere on its island',
  maxBell(GATES.echo) <= BELL.range && maxBell(GATES.final) <= BELL.range,
  `${maxBell(GATES.echo).toFixed(2)}, ${maxBell(GATES.final).toFixed(2)} <= ${BELL.range}`
);
check(
  'the bell never reaches bell-entry',
  minBell(GATES.entry) > BELL.range + 0.5,
  `${minBell(GATES.entry).toFixed(2)} > ${BELL.range}`
);
// The Round's singers, heard through the open door: nearest a creature gets
// to round-exit is its cell edge + its radius
const ROUND_SOURCE_MIN = WORLD_SCALE / 2 + CREATURE_RADIUS;
['echo', 'final'].forEach((k) => {
  const d = dist(W(GATES[k]), W(GATES.entry)) + ROUND_SOURCE_MIN;
  check(
    `${GATES[k].id} never hears The Round through the door`,
    d > ROUND_RANGE + 1,
    `${d.toFixed(1)} > ${ROUND_RANGE}`
  );
});
// creature spots in a set of cells (centre anywhere in the cell: cliffs stop centres)
const creatureSpots = (cells) =>
  cells.flatMap((k) => {
    const [cx, cz] = k.split(',').map(Number);
    const out = [];
    for (let fx = -1.5; fx <= 1.5; fx += 0.5)
      for (let fz = -1.5; fz <= 1.5; fz += 0.5)
        out.push({ x: cx * WORLD_SCALE + fx, z: cz * WORLD_SCALE + fz });
    return out;
  });
const landing = creatureSpots(cellsOf(LANDING));
const terrace = creatureSpots(cellsOf(TERRACE));
const maxD = (spots, g) => Math.max(...spots.map((p) => dist(p, W(g))));
const minD = (spots, g) => Math.min(...spots.map((p) => dist(p, W(g))));
check(
  'D anywhere on the landing reaches bell-final',
  maxD(landing, GATES.final) <= ROUND_RANGE,
  maxD(landing, GATES.final).toFixed(2)
);
check(
  'D anywhere on the landing never reaches bell-entry',
  minD(landing, GATES.entry) > ROUND_RANGE + 1,
  minD(landing, GATES.entry).toFixed(2)
);
check(
  'Q anywhere on the west terrace or the landing reaches both doors',
  Math.max(
    maxD(terrace, GATES.echo),
    maxD(terrace, GATES.final),
    maxD(landing, GATES.final),
    maxD(landing, GATES.echo)
  ) <= VOICE.range,
  `${maxD(terrace, GATES.final).toFixed(2)} <= ${VOICE.range}`
);
check(
  'Q at its start never reaches bell-entry',
  dist(W(VOICE), W(GATES.entry)) > VOICE.range + 3,
  dist(W(VOICE), W(GATES.entry)).toFixed(1)
);
// Pockets: a ledge spot from which the echo door hears Q but the final door
// does not. Every such spot must at least jam bell-entry (a flash at the door).
const ledgeCells = [...new Set(LEDGE.flatMap(cellsOf))];
const pockets = creatureSpots(ledgeCells).filter(
  (p) => dist(p, W(GATES.echo)) <= VOICE.range && dist(p, W(GATES.final)) > VOICE.range
);
check(
  'no silent pocket: a ledge spot the echo door hears but the final door does not jams bell-entry',
  pockets.every((p) => dist(p, W(GATES.entry)) <= VOICE.range),
  `${pockets.length} such spots (x ${
    pockets.length
      ? `${Math.min(...pockets.map((p) => p.x)).toFixed(1)}..${Math.max(
          ...pockets.map((p) => p.x)
        ).toFixed(1)}`
      : '-'
  }), all jam bell-entry`
);
// Connectivity: ledge -> echo -> landing -> final; the landing only via the echo door
const reach = (from, blocked) => {
  const seen = new Set([from]);
  const todo = [from];
  while (todo.length) {
    const [x, z] = todo.pop().split(',').map(Number);
    [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].forEach(([dx, dz]) => {
      const k = `${x + dx},${z + dz}`;
      if ((walkable.has(k) || gateCells.has(k)) && !blocked.has(k) && !seen.has(k)) {
        seen.add(k);
        todo.push(k);
      }
    });
  }
  return seen;
};
const fromSpawn = reach(`${SPAWN.x},${SPAWN.z}`, new Set([`${GATES.echo.x},${GATES.echo.z}`]));
check(
  'the landing is reached only through bell-echo',
  !cellsOf(LANDING).some((k) => fromSpawn.has(k))
);
check(
  'everything is reached through the doors',
  reach(`${SPAWN.x},${SPAWN.z}`, new Set()).size === walkable.size + gateCells.size - 0
);
check(
  'the spawn is beside bell-entry (the arrival)',
  dist(W(SPAWN), W(GATES.entry)) <= WORLD_SCALE
);

const failed = checks.filter((c) => !c.ok);

/** The solved state on a quarter grid (from Q's entry) */
function table() {
  const rows = [];
  const g = { bell: gridOf(BSONG, -QLEAD, 32), Q: gridOf(QSONG, 0, 32), D: gridOf(N, 0, 32) };
  for (let i = 0; i < 64; i += 2) {
    const cell = (s) => (s ? `${s.on ? '' : '~'}${nameOf(s.m)}` : '-');
    const lbl = `${Math.floor(i / 16) + 1}.${(i / 2) % 8}`;
    rows.push(
      `${lbl.padStart(4)} | bell ${cell(g.bell[i]).padEnd(5)} | Q ${cell(g.Q[i]).padEnd(
        5
      )} | D ${cell(g.D[i]).padEnd(5)}`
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
  const outDir = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!outDir) {
    console.error('usage: node puzzles/gen-the-bell.js <outdir> [--table]');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'the-bell.json'), `${JSON.stringify(puzzle, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'the-bell-coda.json'), `${JSON.stringify(coda, null, 2)}\n`);
  console.log(
    `\nwrote the-bell.json (${entities.length} entities) and the-bell-coda.json to ${outDir}: all ${checks.length} constraints pass`
  );
} else if (failed.length) {
  throw new Error(`gen-the-bell: ${failed.map((c) => c.name).join('; ')}`);
}

module.exports = { puzzle, coda, GATES, CREATURES, QSONG, BSONG, ECHO_SONG, FINAL_SONG, QLEAD };
