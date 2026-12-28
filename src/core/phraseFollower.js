/**
 * What of a timed gate's song is being sung, note by note (DESIGN.md "Right
 * notes turn green"): for the player's eyes only. The gate opens by
 * core/phraseMatching, which takes the whole song or nothing; this follows
 * along and says which of its notes work.
 *
 * It lays the song over what it hears as PASSES, each `totalBeats` long, the
 * next one starting where the last ended, from wherever the most of the song
 * is heard right. Within a pass each written note is on its own: sung (right
 * pitch, right length, on time) it is right, whatever else sounds. What a
 * pass found stands until the next one comes to the same place and finds
 * otherwise; a pass nobody sings in finds nothing out (a voice that rests
 * between songs still works), and a voice that has left takes its notes along.
 *
 * Beats here are world beats (core/worldTime), counted from anywhere.
 */
import SongMatcher from 'core/SongMatcher';
import { soundingBeats } from 'core/noteBeats';
import { midiOf } from 'core/pitch';
import { TOL_BEATS } from 'core/phraseMatching';

const LENGTH_EPS = 1e-3; // (a heard length is worked back from milliseconds)
const LATE = TOL_BEATS + 0.05; // a note not in by then (a frame or two more) isn't coming

/** One note of a song: when it is struck, and what it sounds as. */
export const onsetKey = (beat, pitch) => `${beat}|${midiOf(pitch)}`;

const NOTHING = Object.freeze({ right: new Set(), wrong: [], beat: null });

class PhraseFollower {
  /** @param {Array|object} song - a gate's */
  constructor(song) {
    const { onsets, totalBeats } = SongMatcher.targetTimeline(song);
    this.length = totalBeats;
    this.firstBeat = onsets.length > 0 ? onsets[0].beat : 0;
    this.targets = onsets.flatMap(({ beat, notes }) =>
      notes.map((note) => ({
        beat,
        midi: midiOf(note.pitch),
        length: note.durationBeats,
        key: onsetKey(beat, note.pitch),
      }))
    );
    this.clear();
  }

  clear() {
    this._heard = []; // { beat, pitch, midi, length, source }, as they came
    this._start = null; // the beat the pass under way began on
    this._last = null; // what the last pass with a sound in it found
    this._lastScore = 0;
    this._since = null; // the first beat it ever heard anything
    this._view = NOTHING;
    this._staleFrom = -Infinity; // the beat its view must be worked out again
  }

  /**
   * A note begins.
   * @param {{pitch: string}} note - as listeners hear it
   * @param {number} beat
   * @param {?object} source - who sings it
   */
  hear(note, beat, source) {
    if (this.targets.length === 0) return;
    if (this._since === null) this._since = beat;
    this._roll(beat + TOL_BEATS);
    const oldest = beat - 2 * this.length - 1;
    if (this._heard.length > 0 && this._heard[0].beat < oldest) {
      this._heard = this._heard.filter((n) => n.beat >= oldest);
    }
    const heard = {
      beat,
      pitch: note.pitch,
      midi: midiOf(note.pitch),
      length: soundingBeats(note),
      source,
    };
    this._heard.push(heard);
    this._staleFrom = -Infinity;
    this._align(heard);
  }

  /** The newest sound: what a gate that knows none of it calls wrong. */
  newest() {
    const last = this._heard[this._heard.length - 1];
    if (!last) return [];
    return this._heard
      .filter((n) => last.beat - n.beat <= TOL_BEATS)
      .map(({ pitch }) => ({ pitch, beat: this.firstBeat }));
  }

  /**
   * How the song stands.
   * @param {number} now - beat
   * @param {(source: object) => boolean} stillSings - is it in the ear yet
   * @returns {{right: Set<string>, wrong: Array<{pitch: string, beat: number}>,
   *   beat: ?number}} the notes that work (onsetKey), the wrong ones and the
   *   beat of the song each fell on, and the beat of the song sounding now
   *   (null: nothing to follow)
   */
  view(now, stillSings) {
    this._roll(now);
    this._forgetGone(stillSings); // (always: it must keep no area left behind)
    if (this._start === null) return NOTHING;
    const beat = Math.max(0, now - this._start);
    if (now >= this._staleFrom) this._look(beat);
    if (this._start === null) return NOTHING;
    // Until somebody comes in, a pass is only the last one's echo
    const under = this._sung || (this._last && beat <= this.firstBeat + 2 * TOL_BEATS);
    this._view.beat = under ? beat : null;
    return this._view;
  }

  /** Whoever has gone takes their notes along. */
  _forgetGone(stillSings) {
    const gone = (n) => n.source && !stillSings(n.source);
    if (this._heard.some(gone)) {
      this._heard = this._heard.filter((n) => !gone(n));
      this._staleFrom = -Infinity;
    }
    if (this._last && [...this._last.right.values(), ...this._last.wrong].some(gone)) {
      this._last.right.forEach((n, key) => {
        if (gone(n)) this._last.right.delete(key);
      });
      this._last.wrong = this._last.wrong.filter((n) => !gone(n));
      this._staleFrom = -Infinity;
    }
  }

  /** Has the pass under way ended by `now`? Then the next one is. */
  _roll(now) {
    while (this._start !== null && now >= this._start + this.length) {
      const found = this._find(this._start);
      if (found.sung) {
        this._last = found;
        this._lastScore = found.right.size;
        this._start += this.length;
      } else {
        this._lastScore = 0;
        this._start += this.length * Math.floor((now - this._start) / this.length);
      }
      this._staleFrom = -Infinity;
    }
  }

  /**
   * What the pass beginning at `start` holds.
   * @returns {{sung: boolean, right: Map<string, object>, wrong: object[]}}
   *   `right`: the note heard for each one written; `wrong`: each with the
   *   beat of the song it fell on (`at`)
   */
  _find(start) {
    const from = start - TOL_BEATS;
    const notes = this._heard.filter((n) => n.beat >= from && n.beat < from + this.length);
    const right = new Map();
    const wrong = [];
    for (const note of notes) {
      const target = this._targetOf(note, start);
      if (target && !right.has(target.key)) right.set(target.key, note);
      else wrong.push({ ...note, at: this._placeOf(note.beat - start) });
    }
    // Two voices on one note: the gate wants one, so it isn't right yet
    for (const { midi, at } of wrong) right.delete(`${at}|${midi}`);
    return { sung: notes.length > 0, right, wrong };
  }

  /** The written note that `note` is, in a pass beginning at `start`. */
  _targetOf(note, start) {
    return this.targets.find(
      (target) =>
        target.midi === note.midi &&
        Math.abs(start + target.beat - note.beat) <= TOL_BEATS &&
        Math.abs(target.length - note.length) < LENGTH_EPS
    );
  }

  /** The beat a stray note is written at: an onset's, if it came with one. */
  _placeOf(beat) {
    const onset = this.targets.find((target) => Math.abs(target.beat - beat) <= TOL_BEATS);
    return onset ? onset.beat : Math.max(0, Math.round(beat * 12) / 12);
  }

  /** The view at `beat` of the pass under way, and when it will change. */
  _look(beat) {
    const { sung, right, wrong } = this._find(this._start);
    this._sung = sung;
    const last = this._last || { right: new Map(), wrong: [] };
    const passed = (at) => sung && beat > at + LATE;
    const keys = new Set(right.keys());
    const strays = wrong.map(({ pitch, at }) => ({ pitch, beat: at }));
    let next = Infinity;
    const stands = (at) => {
      if (passed(at)) return false;
      if (sung) next = Math.min(next, at + LATE);
      return true;
    };
    for (const { key, beat: at, midi } of this.targets) {
      const nowWrong = wrong.some((n) => n.at === at && n.midi === midi);
      if (last.right.has(key) && !keys.has(key) && !nowWrong && stands(at)) keys.add(key);
    }
    for (const { pitch, at, midi } of last.wrong) {
      const known = keys.has(`${at}|${midi}`) || wrong.some((n) => n.at === at && n.midi === midi);
      if (!known && stands(at)) strays.push({ pitch, beat: at });
    }
    if (keys.size === 0) {
      // Nothing of the song is left to follow
      this._start = null;
      this._last = null;
      this._lastScore = 0;
      return;
    }
    this._view = { right: keys, wrong: strays, beat };
    this._staleFrom = this._start + next + 1e-6;
  }

  /**
   * Does the note just heard say the song began somewhere else? The pass
   * under way stands unless another start has more of the song right (or as
   * much, with less of it missing); one from before the last pass ended must
   * have more right than that pass had, too.
   */
  _align(note) {
    let best = this._start === null ? null : this._score(this._start, note.beat);
    if (best && best.right === 0) best = null;
    for (const target of this.targets) {
      if (target.midi === note.midi && Math.abs(target.length - note.length) < LENGTH_EPS) {
        const score = this._score(note.beat - target.beat, note.beat);
        const back = this._start !== null && score.start < this._start - TOL_BEATS;
        const better =
          !best ||
          score.right > best.right ||
          (score.right === best.right && score.missed < best.missed);
        const same = this._start !== null && Math.abs(score.start - this._start) <= TOL_BEATS;
        if (better && !same && (!back || score.right > this._lastScore)) best = score;
        else if (!best && same) best = { ...score, start: this._start };
      }
    }
    if (best && best.start !== this._start) {
      this._start = best.start;
      this._lastScore = 0;
    }
  }

  _score(start, now) {
    const { right } = this._find(start);
    const missed = this.targets.filter(
      ({ key, beat }) =>
        !right.has(key) && start + beat >= this._since - TOL_BEATS && start + beat < now - TOL_BEATS
    );
    return { start, right: right.size, missed: missed.length };
  }
}

export default PhraseFollower;
