/**
 * How a song of several voices is laid out on its staff planes: up to two
 * voices to a staff and the staves braced (a grand staff), never one tiny
 * staff per voice. Display only: the level's song and the matcher never see
 * it (NotationDisplay hands the result to the renderer; the `staff` keys and
 * `staffGroups` are resound-notation's SPEC-multi-voice-staff.md).
 */
import { midiOf } from 'core/pitch';
import noteBeats from 'core/noteBeats';

const MIDDLE_C = 60;

const membersOf = (step) => (Array.isArray(step) ? step : [step]);

const midisOf = (notes) =>
  notes.flatMap((step) =>
    membersOf(step)
      .filter((note) => note && note.pitch)
      .map((note) => midiOf(note.pitch))
  );

/** Its own clef, else bass if it goes below middle C, else treble. */
const clefOf = ({ clef, notes }) =>
  clef || (Math.min(...midisOf(notes)) < MIDDLE_C ? 'bass' : 'treble');

const isPitched = (step) => membersOf(step).every((note) => note && note.pitch);

/** Do two voices move together, note for note, with no rest anywhere? */
const movesWith = (a, b) =>
  a.notes.length === b.notes.length &&
  a.notes.every((step, i) => {
    const [x] = membersOf(step);
    const [y] = membersOf(b.notes[i]);
    return (
      isPitched(step) &&
      isPitched(b.notes[i]) &&
      x.length === y.length &&
      (x.dotted || 0) === (y.dotted || 0)
    );
  });

const beatsOf = (notes) =>
  notes.reduce((sum, step) => {
    const [note] = membersOf(step);
    return sum + (note && note.length ? noteBeats(note) : 0);
  }, 0);

/**
 * Voices of one clef that move together become one voice of chords; the rest
 * are paired onto shared staves by their highest pitch, higher first (its
 * stems go up). A song of one voice, one whose author laid it out, and one
 * the renderer could not lay out this way (voices of unequal length) come
 * back as they are.
 * @param {Array|{voices: object[]}} song
 * @returns {Array|{voices: object[], staffGroups?: object[]}} never `song` changed
 */
export default function layOutStaves(song) {
  const voices = song && !Array.isArray(song) && song.voices;
  if (!Array.isArray(voices) || voices.length < 2) return song;
  if (song.staffGroups || voices.some((v) => !v || !Array.isArray(v.notes) || v.staff)) return song;
  const beats = beatsOf(voices[0].notes);
  if (voices.some((v) => Math.abs(beatsOf(v.notes) - beats) > 1e-6)) return song;

  const merged = []; // { voice, clef, top }
  voices.forEach((declared, i) => {
    const voice = { ...declared, id: declared.id ?? `v${i}` };
    const clef = clefOf(voice);
    const together = merged.find((m) => m.clef === clef && movesWith(m.voice, voice));
    if (together) {
      together.voice.notes = together.voice.notes.map((step, k) => [
        ...membersOf(step),
        ...membersOf(voice.notes[k]),
      ]);
    } else {
      merged.push({ voice, clef });
    }
  });
  merged.forEach((m) => {
    m.top = Math.max(...midisOf(m.voice.notes));
  });

  const laidOut = [];
  for (const [clef, key] of [
    ['treble', 'upper'],
    ['bass', 'lower'],
  ]) {
    merged
      .filter((m) => (clef === 'bass') === (m.clef === 'bass'))
      .sort((a, b) => b.top - a.top)
      .forEach(({ voice, clef: own }, i) => {
        const pair = Math.floor(i / 2);
        laidOut.push({ ...voice, clef: own, staff: pair === 0 ? key : `${key}${pair + 1}` });
      });
  }
  const result = { ...song, voices: laidOut };
  if (new Set(laidOut.map((v) => v.staff)).size > 1) {
    result.staffGroups = [{ type: 'brace', voiceIds: laidOut.map((v) => v.id) }];
  }
  return result;
}
