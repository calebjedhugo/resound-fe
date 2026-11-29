/**
 * fillMeasure — the rests that complete a song's LAST measure (the song
 * editor writes them as it closes: SongEditorModal).
 *
 * Measures are barred as the editor bars them (NotationEditor `_roomAt`,
 * SongModel): entries in order, a chord one duration (its first member's),
 * an entry that would cross the barline starting the next measure. Resound
 * songs have no pickup: every song starts on a downbeat, so a short last
 * measure is never an anacrusis and is always completed.
 *
 * The rests go in by convention, the largest value that starts on its own
 * beat grid, never hiding a beat:
 * - simple time (2/4, 3/4, 4/4, 2/2 …): the beat is completed first, in
 *   values aligned within it (a 16th then an 8th), then whole beats in the
 *   largest value aligned to the bar (4/4 after one beat: a quarter, then a
 *   half on beat 3 — never a half on beat 2, never a dotted half; 3/4 after
 *   one beat: two quarters).
 * - compound time (3/8, 6/8, 9/8, 12/8 …; beat = a dotted value): the beat's
 *   eighth (subdivision) completed first, then a quarter for the beat's last
 *   two eighths, then each beat a dotted-quarter rest (two beats on the
 *   half bar of 12/8: a dotted half).
 * Nothing below a 32nd: a song whose rhythm needs one is left alone, as is
 * an unmetered one.
 */
import { lengthBeats } from 'core/noteBeats';

// Ticks per whole note: a 32nd is 4, a double-dotted 32nd 7
const TICKS = 128;
const SMALLEST = 4; // a 32nd: the palette's shortest value

/** An entry's length in ticks (a chord: its first member), or NaN if off the tick grid. */
function entryTicks(entry) {
  const note = Array.isArray(entry) ? entry[0] : entry;
  if (!note) return 0;
  const ticks = (lengthBeats(note.length, note.dotted) / 4) * TICKS;
  return Math.abs(ticks - Math.round(ticks)) < 1e-6 ? Math.round(ticks) : NaN;
}

/** Where the last measure stands: ticks used in it (0 = it is whole), or NaN. */
function ticksIntoLastMeasure(entries, measure) {
  let used = 0;
  for (const entry of entries) {
    const dur = entryTicks(entry);
    if (!Number.isFinite(dur)) return NaN;
    if (used + dur > measure) used = 0; // crossing the barline: it starts the next
    used += dur;
    if (used === measure) used = 0;
  }
  return used;
}

/** A rest of `ticks`: plain, or dotted (one and a half of a plain value). */
function rest(ticks) {
  const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;
  if (isPow2(ticks)) return { length: `1/${TICKS / ticks}` };
  return { length: `1/${(TICKS * 3) / (ticks * 2)}`, dotted: true };
}

/** The largest power-of-two value ≤ `limit` that starts on its own grid at `pos` and ends by `end`. */
function alignedValue(pos, end, limit) {
  for (let v = limit; v >= SMALLEST; v /= 2) {
    if (pos % v === 0 && pos + v <= end) return v;
  }
  return 0;
}

/**
 * The rests (in ticks) from `pos` to the end of a measure of `[n, d]`.
 * @returns {number[]|null} null when a value below a 32nd would be needed
 */
function restTicks(pos, [n, d]) {
  const unit = TICKS / d;
  const measure = n * unit;
  const compound = n % 3 === 0 && (n > 3 || d >= 8);
  const beat = compound ? 3 * unit : unit;
  const out = [];
  let p = pos;
  const take = (v) => {
    out.push(v);
    p += v;
  };
  if (compound) {
    // The subdivision (an eighth in /8) completed, then the beat
    while (p % unit !== 0) {
      const v = alignedValue(p, p - (p % unit) + unit, unit / 2);
      if (!v) return null;
      take(v);
    }
    const into = (p % beat) / unit; // eighths into the beat: 0, 1 or 2
    if (into === 1) take(2 * unit);
    else if (into === 2) take(unit);
    while (p < measure) take(p % (2 * beat) === 0 && p + 2 * beat <= measure ? 2 * beat : beat);
  } else {
    while (p % beat !== 0) {
      const v = alignedValue(p, p - (p % beat) + beat, beat / 2);
      if (!v) return null;
      take(v);
    }
    while (p < measure) {
      const v = alignedValue(p, measure, TICKS);
      if (!v) return null;
      take(v);
    }
  }
  return out;
}

/** One staff's entries with its last measure completed (the same array if it needs nothing). */
function fillLine(entries, timeSignature) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;
  const [n, d] = timeSignature;
  const measure = n * (TICKS / d);
  const used = ticksIntoLastMeasure(entries, measure);
  if (!Number.isFinite(used) || used === 0 || used >= measure || used % SMALLEST !== 0) {
    return entries;
  }
  const ticks = restTicks(used, timeSignature);
  if (!ticks || ticks.length === 0) return entries;
  return [...entries, ...ticks.map(rest)];
}

/**
 * A song (flat entries, or a grand staff's `{ voices }`, each staff on its
 * own) with every staff's incomplete last measure completed by rests. An
 * empty staff stays empty.
 * @param {Array|{voices: Array<{id: string, notes: Array}>}} song
 * @param {?[number, number]} timeSignature - null: unmetered (nothing to fill)
 * @returns {{song: Array|object, rests: number}} the song (the same object
 *   when nothing was added) and how many rests went in
 */
export default function fillLastMeasure(song, timeSignature) {
  const metered =
    Array.isArray(timeSignature) &&
    timeSignature[0] > 0 &&
    Number.isInteger(TICKS / timeSignature[1]);
  if (!metered || !song) return { song, rests: 0 };
  if (Array.isArray(song)) {
    const filled = fillLine(song, timeSignature);
    return { song: filled, rests: filled.length - song.length };
  }
  if (!Array.isArray(song.voices)) return { song, rests: 0 };
  let rests = 0;
  const voices = song.voices.map((voice) => {
    const notes = fillLine(voice.notes, timeSignature);
    if (notes === voice.notes) return voice;
    rests += notes.length - voice.notes.length;
    return { ...voice, notes };
  });
  return rests ? { song: { ...song, voices }, rests } : { song, rests: 0 };
}
