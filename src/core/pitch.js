/**
 * Pitch spelling: the ONE parser of pitch strings ('C4', 'F#5', 'Bb3',
 * 'E#4', 'Cb4', 'F##4', 'Bbb3') in the game and the editor.
 *
 * Scientific pitch: the octave number belongs to the LETTER, so a spelling
 * may sound in the next octave over: Cb4 = B3 (MIDI 59), B#3 = C4 (60).
 * Accidentals: '#', 'b', '##', 'bb' (the schema has no 'x').
 *
 * Resound is played by EAR: what a pitch SOUNDS as (its MIDI number) is what
 * matching, harmony and colour read; the spelling is only how it is written.
 */

// Semitones above C of each letter
const LETTER_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ALTERATION = { '': 0, '#': 1, '##': 2, b: -1, bb: -2 };

/** Letter, accidental, octave. Octave may be negative (a sub-contra note). */
export const PITCH_PATTERN = /^([A-G])(##|bb|#|b)?(-?\d+)$/;

/** The accidentals a spelling may carry, flattest first. */
export const ACCIDENTAL_LADDER = ['bb', 'b', '', '#', '##'];

/**
 * A pitch string's parts, or null if it isn't one.
 * @param {string} pitch
 * @returns {{letter: string, accidental: string, octave: number}|null}
 */
export function parsePitch(pitch) {
  const m = typeof pitch === 'string' ? PITCH_PATTERN.exec(pitch) : null;
  if (!m) return null;
  return { letter: m[1], accidental: m[2] || '', octave: Number(m[3]) };
}

/** Is this a pitch string the game reads? */
export function isPitch(pitch) {
  return parsePitch(pitch) !== null;
}

/**
 * MIDI number of a pitch string ('C4' = 60, 'E#4' = 65, 'Cb4' = 59,
 * 'B#3' = 60, 'F##4' = 67); NaN if it isn't one.
 * @param {string} pitch
 * @returns {number}
 */
export function pitchToMidi(pitch) {
  const p = parsePitch(pitch);
  if (!p) return NaN;
  return (p.octave + 1) * 12 + LETTER_SEMITONES[p.letter] + ALTERATION[p.accidental];
}

// Pitch strings are a small fixed vocabulary, and per-frame paths ask
const midiCache = new Map();

/** pitchToMidi, memoized (the per-frame paths: colour, forces, matching). */
export function midiOf(pitch) {
  let midi = midiCache.get(pitch);
  if (midi === undefined) {
    midi = pitchToMidi(pitch);
    if (typeof pitch === 'string') midiCache.set(pitch, midi);
  }
  return midi;
}

/**
 * Do two pitch strings SOUND the same (octave-exact; E#5 = F5, B#3 = C4)?
 * Two strings that aren't pitches are the same only when spelled alike.
 */
export function samePitch(a, b) {
  if (a === b) return true;
  const ma = midiOf(a);
  const mb = midiOf(b);
  return Number.isFinite(ma) && ma === mb;
}

/**
 * What a pitch is keyed by wherever pitches are grouped or compared: its
 * MIDI number, or the string itself when it isn't a pitch (so malformed
 * data still only ever meets itself).
 */
export function soundingKey(pitch) {
  const midi = midiOf(pitch);
  return Number.isFinite(midi) ? midi : pitch;
}

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** A MIDI number spelled with sharps (61 -> 'C#4'). */
export function midiToPitch(midi) {
  const pc = ((midi % 12) + 12) % 12;
  return `${SHARP_NAMES[pc]}${Math.floor(midi / 12) - 1}`;
}

/** 'F#4' -> 'F♯4', 'Bbb3' -> 'B♭♭3' (how the editor names a pitch). */
export function pitchLabel(pitch) {
  return String(pitch).replace(
    /([A-G])(##|bb|#|b)/g,
    (_, letter, acc) => letter + acc.replace(/#/g, '♯').replace(/b/g, '♭')
  );
}
