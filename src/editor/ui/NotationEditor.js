/**
 * NotationEditor — interactive, container-plus-JSON song editor.
 *
 * The engraving is delegated entirely to `NotationRenderer`: on every edit the
 * editor rebuilds the song JSON and re-renders, so chords, stems, flags,
 * ledger lines, beaming, accidentals, and barlines always match the library's
 * single source of truth. The editor owns only the *interaction* layer —
 * selection, an edit cursor, a pitch cursor, click-to-place, and keyboard
 * commands — which it overlays on the rendered SVG using the stable
 * `data-voice-id` / `data-note-index` hooks the renderer stamps on its output.
 *
 * Entry (the designer's rulings, 2026-11-24): pitches are put on and taken
 * off the entry at the edit cursor at the PITCH CURSOR (a staff line or
 * space, moved up/down): on a rest a pitch makes it a note, on a note's own
 * pitch it comes off (the last one leaves the rest), anywhere else it joins
 * the chord (a creature's song holds one note: there the note moves). With
 * NOTHING at the edit cursor (an empty song), ✕ enters a NOTE at the pitch
 * cursor, of the chosen duration; a rest of it goes in with R2+✕ / r / a
 * duration key. Either must fit in what is left of its measure. No pitch
 * ever goes in on the editor's own initiative. Every pitch put on sounds
 * (a quarter note at the tempo, the player's `sound`), never an undo, redo
 * or load. The edit cursor opens at the END of the song. Each action is a
 * public method (cross, insertRest, erase, stepAccidental, ...) that the
 * keyboard and the controller (SongEditorModal.padAction) both call.
 *
 * Keyboard input renders at most once per animation frame, and only what
 * changed: an edit re-renders the score, a selection/cursor/voice move only
 * redraws the overlay, any other key draws nothing. A change of the staff's
 * width re-renders the same way (the editor observes it, not the renderer).
 *
 * Consumers hand over a container and a song, and receive edited songs back
 * through `onChange`. They never touch notation internals.
 *
 *   new NotationEditor({
 *     container,                 // HTMLElement to build the editor UI into
 *     controlsContainer,         // where Play/Stop/Clear, the hint and the status go
 *                                //   (default: container)
 *     song,                      // initial song: flat notes[] or { voices, staffGroups }
 *     keySignature = 'C',
 *     timeSignature = [4, 4],    // or null for unmetered
 *     clef = null,               // single-staff clef override ('treble'|'bass'|...)
 *     staffGroups = [],          // grand-staff config (brace group) enables two voices
 *     polyphonic = true,         // allow chords (a creature's song: false)
 *     scale = 2.5,               // display scale (larger than the professional default)
 *     onChange = (song) => {},   // called with a fresh song object after every edit
 *   })
 */

import { NotationRenderer } from 'resound-notation';
import SongModel from 'editor/model/SongModel';
import RhythmPalette, { DURATIONS } from 'editor/ui/RhythmPalette';
import {
  yToPitch,
  staffPitch,
  stepStaffPitch,
  clampStaffPitch,
  middleLinePitch,
  keyPitch,
} from 'editor/ui/staffCoords';
import { midiOf } from 'editor/model/mergeVoices';
import { ACCIDENTAL_LADDER, parsePitch, pitchLabel } from 'core/pitch';
import { inferClef } from 'resound-notation/lib/clefInference';
import { pitchToStaffY } from 'resound-notation/lib/notePositions';

const SVG_NS = 'http://www.w3.org/2000/svg';
const EPS = 1e-9;
// The accidentals a note steps through (L2 + up/down): flat, natural, sharp
// (the middle of core/pitch's ladder; a double accidental steps back into it)
const NATURAL_RUNG = ACCIDENTAL_LADDER.indexOf('');
const STEP_REACH = 1;
const STATUS_MS = 5000; // a refusal's message stays this long
const GRAND_STAFF_VOICES = ['treble', 'bass'];
// A staff group's middle line, in its own coordinates (its lines run 10..90)
const STAFF_MIDDLE_Y = 50;

// ── Dotted-duration normalization ─────────────────────────────────────
// SongModel represents a dotted value as a fraction: one dot numerator 3
// (a dotted quarter is '3/8'), a DOUBLE dot numerator 7 (a double-dotted
// quarter is '7/16'). The renderer instead wants a base length plus a
// `dotted` field ('1/4' + `dotted: true`; double: `dotted: 2`). We
// translate at the boundary in both directions so the model keeps its
// fraction invariant (measure fit is plain fraction math) while stored and
// rendered songs use the canonical form (which the game display also
// engraves, and the game's matching reads: core/noteBeats).

const isPow2 = (d) => d > 0 && (d & (d - 1)) === 0;
// A value's numerator by its dots: none 1, one 3, two 7 (2^(dots+1) - 1)
const DOT_NUMERATORS = [1, 3, 7];
const MAX_DOTS = DOT_NUMERATORS.length - 1;

/**
 * A model length's base value and dots: '3/8' -> { base: '1/4', dots: 1 },
 * '7/16' -> { base: '1/4', dots: 2 }, '1/4' -> { base: '1/4', dots: 0 }.
 */
function splitLength(length) {
  const [n, d] = String(length).split('/').map(Number);
  const dots = DOT_NUMERATORS.indexOf(n);
  if (dots > 0 && isPow2(d) && d >= 2 ** dots) return { base: `1/${d / 2 ** dots}`, dots };
  return { base: String(length), dots: 0 };
}

/** splitLength's inverse: ('1/4', 2) -> '7/16'. */
function joinLength(base, dots) {
  if (!dots) return base;
  const [, d] = String(base).split('/').map(Number);
  return `${DOT_NUMERATORS[dots]}/${d * 2 ** dots}`;
}

/** Stored/canonical note ({length, dotted}) -> model fraction form. */
function normalizeInNote(note) {
  const out = { ...note };
  if (out.dotted) {
    out.length = joinLength(out.length, out.dotted === 2 ? 2 : 1);
    delete out.dotted;
  }
  return out;
}

/** Model fraction form -> canonical note the renderer understands. */
function normalizeOutNote(note) {
  const out = { ...note };
  const { base, dots } = splitLength(out.length);
  if (dots) {
    out.length = base;
    out.dotted = dots === 2 ? 2 : true;
  }
  return out;
}

const mapEntry = (fn) => (entry) => (Array.isArray(entry) ? entry.map(fn) : fn(entry));
const normalizeIn = mapEntry(normalizeInNote);
const normalizeOut = mapEntry(normalizeOutNote);

/** A length fraction as a share of a whole note ('3/8' -> 0.375). */
function fraction(length) {
  const [n, d] = String(length).split('/').map(Number);
  return n / d;
}

const isRestEntry = (entry) => !Array.isArray(entry) && !(entry && entry.pitch);
const membersOf = (entry) => (Array.isArray(entry) ? entry : [entry]);
const entryLength = (entry) => (Array.isArray(entry) ? entry[0].length : entry.length);
const accidentalOf = (pitch) => (parsePitch(pitch) || { accidental: '' }).accidental;
const withAccidental = (pitch, acc) => {
  const p = parsePitch(pitch);
  return p ? `${p.letter}${acc}${p.octave}` : pitch;
};
/** 'F#4' -> 'F♯4' (how the status and the pitch cursor name a pitch). */
const pitchName = pitchLabel;

// ── Ties (per note: `tie: 'start' | 'continue' | 'stop'`) ──────────────
/** Whether a note ties on to the next entry (start / continue). */
const tiesOn = (note) => note.tie === 'start' || note.tie === 'continue';
/** Whether a note is tied from the entry before (continue / stop). */
const tiedFrom = (note) => note.tie === 'continue' || note.tie === 'stop';

/** Write a note's tie from whether it is tied from before / on to next. */
function setTie(note, from, on) {
  const tie = { '00': null, 10: 'stop', '01': 'start', 11: 'continue' }[`${+!!from}${+!!on}`];
  if (tie) note.tie = tie;
  else delete note.tie;
}

/**
 * Keep every tie joined: a tie stands only while the same pitch is in the
 * next entry with a tie in from it — an edit that moved, removed or
 * re-pitched either end (or put an entry between) leaves no half-tie
 * behind. In place, over the model's entries.
 */
export function repairTies(entries) {
  const joined = new Set(); // `${index}|${pitch}`: entry index ties on to index + 1
  entries.forEach((entry, i) => {
    if (isRestEntry(entry)) return;
    const next = entries[i + 1];
    if (!next || isRestEntry(next)) return;
    membersOf(entry).forEach((note) => {
      if (!tiesOn(note)) return;
      if (membersOf(next).some((n) => n.pitch === note.pitch && tiedFrom(n))) {
        joined.add(`${i}|${note.pitch}`);
      }
    });
  });
  entries.forEach((entry, i) => {
    if (isRestEntry(entry)) return;
    membersOf(entry).forEach((note) => {
      if (!note.tie) return;
      setTie(note, joined.has(`${i - 1}|${note.pitch}`), joined.has(`${i}|${note.pitch}`));
    });
  });
}

/** Duration of a length fraction in quarter-note beats ('1/4' -> 1, '3/8' -> 1.5). */
function fractionToQuarterBeats(length) {
  const [n, d] = String(length).split('/').map(Number);
  return (n / d) * 4;
}

export default class NotationEditor {
  constructor({
    container,
    controlsContainer = null,
    song = [],
    keySignature = 'C',
    timeSignature = [4, 4],
    clef = null,
    staffGroups = [],
    polyphonic = true,
    scale = 2.5,
    tempo = 120,
    player = null,
    onChange = () => {},
  } = {}) {
    this._container = container;
    this._controlsContainer = controlsContainer || container;
    this._keySignature = keySignature;
    this._timeSignature = timeSignature;
    this._clefOverride = clef;
    this._staffGroups = staffGroups;
    this._polyphonic = polyphonic;
    this._scale = scale;
    this._tempo = tempo;
    // Optional audio player, e.g. a resound-sound Instrument. The notation
    // library stays audio-free; the consumer injects sound. Interface:
    // `play({ data, tempo, basis })`, `stop()` and (optional) `sound(pitch,
    // seconds)`: one pitch put on the staff, heard on its own. Playback still
    // animates the visual cursor (via the renderer) even when no player is
    // supplied.
    this._player = player;
    this._playing = false;
    this._rafId = null;
    this._playbackAt = null; // { beat, voiceId } the playback cursor last showed
    this._onChange = onChange;

    // What the staff on screen shows, so a frame can skip what didn't change.
    this._revision = 0; // bumped by every edit to the notes
    this._renderedRevision = -1;
    this._decoratedSvg = null; // the renderer output the overlay was drawn on
    this._entries = {}; // voice id -> that SVG's note/rest elements
    this._shownView = null; // the selection/cursor/voice the overlay shows
    this._cursorLine = null;
    this._renderFrameId = null; // pending keyboard render
    this._engravedWidth = 0; // the staff's width when it was last engraved
    this._resized = false; // its width changed since then
    this._resizeObserver = null;
    this._revealPending = false; // scroll the cursor into sight on the next overlay

    this._isGrandStaff = staffGroups.length > 0 && staffGroups.some((g) => g.type === 'brace');

    const ts = timeSignature || [4, 4];
    this._voiceModels = this._isGrandStaff
      ? [new SongModel(ts), new SongModel(ts)]
      : [new SongModel(ts)];
    this._activeVoiceIndex = 0;

    this._loadSong(song);
    // The edit cursor opens at the END of the song, on its last entry
    this._voiceModels.forEach((m) => this._cursorToEnd(m));
    // Each staff's pitch cursor: a staff position (letter + octave)
    this._pitchCursors = this._voiceModels.map((m, i) => this._startingPitchCursor(m, i));
    this._statusTimer = null;
    this._build();
  }

  /** Put a voice's edit cursor after its last entry, that entry selected. */
  _cursorToEnd(model) {
    model._cursorPosition = model._notes.length;
    model._selectedIndex = model._notes.length ? model._notes.length - 1 : null;
  }

  /**
   * Where a staff's pitch cursor starts: on the last pitch written (a
   * chord's top), else the staff's middle line. Only a cursor — no pitch
   * goes in until the user puts one there.
   */
  _startingPitchCursor(model, voiceIndex) {
    const clef = this._voiceClef(voiceIndex);
    for (let i = model._notes.length - 1; i >= 0; i -= 1) {
      const entry = model._notes[i];
      if (!isRestEntry(entry)) {
        const top = membersOf(entry).reduce((a, b) => (midiOf(b.pitch) > midiOf(a.pitch) ? b : a));
        return clampStaffPitch(staffPitch(top.pitch), clef);
      }
    }
    return middleLinePitch(clef);
  }

  _voiceClef(voiceIndex) {
    return this._isGrandStaff ? GRAND_STAFF_VOICES[voiceIndex] : this._resolveSingleClef();
  }

  // ── Model / voice helpers ──────────────────────────────────────────

  _activeModel() {
    return this._voiceModels[this._activeVoiceIndex];
  }

  _voiceIds() {
    return this._isGrandStaff ? GRAND_STAFF_VOICES : ['v0'];
  }

  _activeVoiceId() {
    return this._voiceIds()[this._activeVoiceIndex];
  }

  _resolveSingleClef() {
    if (this._clefOverride) return this._clefOverride;
    const notes = this._voiceModels[0].toSongArray();
    const pitched = notes.filter((e) => (Array.isArray(e) ? true : !!e.pitch));
    if (pitched.length === 0) return 'treble';
    return inferClef(pitched);
  }

  _activeClef() {
    return this._voiceClef(this._activeVoiceIndex);
  }

  _canonicalNotes(voiceIndex) {
    return this._voiceModels[voiceIndex].toSongArray().map(normalizeOut);
  }

  // ── Load / build JSON ──────────────────────────────────────────────

  _loadSong(song) {
    if (this._isGrandStaff && song && Array.isArray(song.voices)) {
      song.voices.forEach((voice, i) => {
        if (this._voiceModels[i]) {
          this._voiceModels[i].fromSongArray((voice.notes || []).map(normalizeIn));
        }
      });
    } else if (Array.isArray(song)) {
      this._voiceModels[0].fromSongArray(song.map(normalizeIn));
    }
  }

  /** Build the render input (voices form, explicit ids, canonical durations). */
  _buildRenderJSON() {
    const base = { keySignature: this._keySignature, timeSignature: this._timeSignature };
    if (this._isGrandStaff) {
      return {
        ...base,
        staffGroups: this._staffGroups,
        voices: [
          { id: 'treble', clef: 'treble', notes: this._canonicalNotes(0) },
          { id: 'bass', clef: 'bass', notes: this._canonicalNotes(1) },
        ],
      };
    }
    return {
      ...base,
      voices: [{ id: 'v0', clef: this._resolveSingleClef(), notes: this._canonicalNotes(0) }],
    };
  }

  /** Build the song to emit to the consumer (puzzle-JSON shape). */
  _buildOutputSong() {
    if (this._isGrandStaff) {
      return {
        voices: [
          { id: 'treble', clef: 'treble', notes: this._canonicalNotes(0) },
          { id: 'bass', clef: 'bass', notes: this._canonicalNotes(1) },
        ],
        staffGroups: JSON.parse(JSON.stringify(this._staffGroups)),
      };
    }
    return this._canonicalNotes(0);
  }

  _emitChange() {
    this._voiceModels.forEach((m) => repairTies(m._notes));
    this._revision += 1;
    this._onChange(JSON.parse(JSON.stringify(this._buildOutputSong())));
  }

  // ── DOM build ──────────────────────────────────────────────────────

  _build() {
    this._container.innerHTML = '';

    const paletteContainer = document.createElement('div');
    // Pinned to the top of the scrolling body (editor.css), so the values,
    // dot and tie stay in sight while a long song scrolls under them
    paletteContainer.className = 'rhythm-palette-bar';
    // A button clicked hands the keys back to the staff (here and below):
    // left on the button, they reached nothing
    this._palette = new RhythmPalette(paletteContainer, () => this.focus());
    this._container.appendChild(paletteContainer);

    this._staffEl = document.createElement('div');
    this._staffEl.className = 'notation-staff';
    this._staffEl.tabIndex = 0; // focusable for keyboard input
    this._container.appendChild(this._staffEl);

    // The staff's width is observed here, not by the renderer: its own
    // observer re-engraves without the overlay (see _observeStaffWidth).
    this._renderer = new NotationRenderer({
      container: this._staffEl,
      scale: this._scale,
      observeContainer: false,
    });

    this._renderStaff();
    this._observeStaffWidth();

    this._staffEl.addEventListener('click', (e) => this._handleStaffClick(e));
    this._staffEl.addEventListener('keydown', (e) => this._handleKeyDown(e));

    this._buildControls();
  }

  /**
   * Play / Stop / Clear, the shortcut hint and the status line (a refused
   * action says why there) — in the controls container (the modal's
   * always-visible footer).
   */
  _buildControls() {
    const controls = document.createElement('div');
    controls.className = 'song-editor-controls';
    const button = (label, className, onClick) => {
      const btn = document.createElement('button');
      btn.className = `editor-btn ${className}`;
      btn.type = 'button';
      btn.textContent = label;
      btn.onclick = () => {
        onClick();
        this.focus();
      };
      return btn;
    };
    const transport = document.createElement('div');
    transport.className = 'playback-controls';
    transport.appendChild(button('Play', 'song-play-btn', () => this.play()));
    transport.appendChild(button('Stop', 'song-stop-btn', () => this.stop()));
    controls.appendChild(transport);

    const editControls = document.createElement('div');
    editControls.className = 'song-edit-controls';
    editControls.appendChild(button('Clear', 'song-clear-btn', () => this.clear()));
    controls.appendChild(editControls);

    const text = document.createElement('div');
    text.className = 'song-edit-text';
    const hint = document.createElement('div');
    hint.className = 'song-edit-hint';
    hint.textContent = [
      '2–7 or r: a rest (32nd … whole)',
      '↑/↓ pitch cursor',
      'Enter: a new note (← onto a note first: the pitch on / off it)',
      '⇧Enter: a new note before the one the cursor is on',
      '⇧↑/⇧↓ accidental',
      '←/→ move',
      '. dot (twice: double dot)',
      't tie (the note at the pitch cursor)',
      'Del: note → rest → gone',
      'click: a note at the cursor',
      this._polyphonic ? '⇧-click: add to the chord' : null,
      this._isGrandStaff ? 'Tab / ⇧Tab other staff' : null,
      'Space play/stop',
      '⌘Z undo, ⇧⌘Z redo',
    ]
      .filter(Boolean)
      .join(' · ');
    text.appendChild(hint);
    this._statusEl = document.createElement('div');
    this._statusEl.className = 'song-edit-status';
    this._statusEl.setAttribute('role', 'status');
    text.appendChild(this._statusEl);
    controls.appendChild(text);

    this._controlsEl = controls;
    this._controlsContainer.appendChild(controls);
  }

  /** Say why an action did nothing (cleared by the next action, or in time). */
  _status(message = '') {
    if (!this._statusEl) return;
    this._statusEl.textContent = message;
    if (this._statusTimer) clearTimeout(this._statusTimer);
    this._statusTimer = message
      ? setTimeout(() => {
          this._statusTimer = null;
          if (this._statusEl) this._statusEl.textContent = '';
        }, STATUS_MS)
      : null;
  }

  /** What the status line says now ('' if nothing). */
  get status() {
    return this._statusEl ? this._statusEl.textContent : '';
  }

  /** Say something in the status line (the modal's: nothing to undo). */
  showStatus(message) {
    this._status(message);
  }

  /**
   * Give the staff the keyboard — without scrolling to it: focusing a staff
   * taller than the modal scrolled the duration palette out of sight. A
   * move or an edit scrolls the cursor itself into view.
   */
  focus() {
    if (this._staffEl && document.activeElement !== this._staffEl) {
      this._staffEl.focus({ preventScroll: true });
    }
  }

  /** Whether this is a grand staff (two staves, braced). */
  get isGrandStaff() {
    return this._isGrandStaff;
  }

  /** Which staff of a grand staff is being edited (0 treble, 1 bass; else 0). */
  get activeVoiceIndex() {
    return this._activeVoiceIndex;
  }

  /** The selected note/chord of the active staff, canonical form, or null. */
  get selectedNote() {
    const model = this._activeModel();
    const entry = model._selectedIndex === null ? null : model._notes[model._selectedIndex];
    return entry ? JSON.parse(JSON.stringify(normalizeOut(entry))) : null;
  }

  /** The active staff's edit cursor: the index an entry goes in at. */
  get cursorPosition() {
    return this._activeModel()._cursorPosition;
  }

  /** The active staff's pitch cursor: a staff position ('E4', no accidental). */
  get pitchCursor() {
    const i = this._activeVoiceIndex;
    this._pitchCursors[i] = clampStaffPitch(this._pitchCursors[i], this._activeClef());
    return this._pitchCursors[i];
  }

  /** The palette (its duration and dot), for the controller's L1 / R1. */
  get palette() {
    return this._palette;
  }

  /**
   * Show `song` (an undo / redo restored it), keeping each staff's cursor
   * and selection where they were as far as the notes still reach.
   */
  setSong(song) {
    const kept = this._voiceModels.map((m) => [m._cursorPosition, m._selectedIndex]);
    this._voiceModels.forEach((m) => m.fromSongArray([]));
    this._loadSong(song || []);
    this._voiceModels.forEach((m, i) => {
      const [cursor, selected] = kept[i];
      m._cursorPosition = Math.min(cursor, m._notes.length);
      m._selectedIndex = selected !== null && selected < m._notes.length ? selected : null;
      if (m._selectedIndex === null && m._cursorPosition === m._notes.length) this._cursorToEnd(m);
    });
    this._revision += 1;
    this._renderStaff();
  }

  /** Remove every note from the active voice. */
  clear() {
    this._activeModel().fromSongArray([]);
    this._emitChange();
    this._renderStaff();
  }

  // ── Editing actions (the keyboard's and the controller's) ──────────
  // Each edits the active staff, says in the status line why it did
  // nothing when it refuses, and returns whether it did something. The
  // overlay / staff catch up on the next frame (or at once without rAF).

  /** Run an action: clear the old message, act, then bring the staff up to date. */
  _act(action) {
    this._status('');
    this._revealPending = true;
    const done = action(this._activeModel());
    this._requestRender();
    return done;
  }

  /**
   * The index of the entry at the edit cursor (the selected one), or null:
   * nothing there, and an action on it quietly does nothing (✕ enters a
   * note instead: cross).
   */
  _target(model) {
    const i = model._selectedIndex;
    if (i === null || i >= model._notes.length) return null;
    return i;
  }

  /**
   * A pitch just went on the staff: hear it alone, a quarter note at the
   * tempo, in the player's voice (SongEditorModal: the creature voice).
   * Only edits call this — never an undo, a redo or a load.
   */
  _sound(pitch) {
    if (!pitch || !this._player || typeof this._player.sound !== 'function') return;
    try {
      this._player.sound(pitch, 60 / (this._tempo || 120));
    } catch {
      // Audio is optional; a player failure must not break the editor.
    }
  }

  /** A measure's length as a share of a whole note (Infinity: unmetered). */
  _measureLength() {
    if (!this._timeSignature) return Infinity;
    const [n, d] = this._timeSignature;
    return n / d;
  }

  /**
   * What is left of the measure an entry at `index` would start in (as a
   * share of a whole note), measuring the entries before it as SongModel
   * bars them: an entry that would cross the barline starts the next measure.
   */
  _roomAt(model, index) {
    const measure = this._measureLength();
    if (measure === Infinity) return Infinity;
    let used = 0;
    for (let i = 0; i < index && i < model._notes.length; i += 1) {
      const dur = fraction(entryLength(model._notes[i]));
      if (used + dur > measure + EPS) used = 0;
      used += dur;
      if (Math.abs(used - measure) < EPS) used = 0;
    }
    return measure - used;
  }

  /** Whether `length` fits at `index`; says why not when it doesn't. */
  _fits(model, index, length, what) {
    const room = this._roomAt(model, index);
    const need = fraction(length);
    if (need <= room + EPS) return true;
    const unit = this._timeSignature[1];
    const beats = (share) => {
      const n = Math.round(share * unit * 1000) / 1000;
      return `${n} beat${n === 1 ? '' : 's'}`;
    };
    this._status(`No room: ${what} needs ${beats(need)}; ${beats(room)} left in this measure`);
    return false;
  }

  /**
   * Enter an entry (a note, else a rest) of `length` at the cursor, select
   * it and leave the cursor after it, so the next entry follows it.
   */
  _enter(model, pitch, length) {
    if (model._cursorPosition >= model._notes.length) {
      if (pitch) model.appendNote(pitch, length);
      else model.appendRest(length);
    } else {
      if (pitch) model.insertNote(pitch, length);
      else model.insertRest(length);
      model.advanceCursor();
    }
    model._selectedIndex = model._cursorPosition - 1;
    this._emitChange();
    this._sound(pitch);
  }

  /**
   * R2 + ✕ / a duration key / r: a rest of the chosen duration (default the
   * palette's) at the edit cursor — refused when it won't fit in what is
   * left of the measure (at the end of the song a new measure has room).
   */
  insertRest(length = this._palette.activeLength) {
    return this._act((model) => {
      if (!this._fits(model, model._cursorPosition, length, 'that rest')) return false;
      this._enter(model, null, length);
      return true;
    });
  }

  /**
   * ✕: with the dot chosen, the entry at the cursor's dots step (none →
   * one → two → none); with the tie chosen, the note under the pitch
   * cursor ties to (or unties from) the same pitch in the next entry. Else,
   * with the cursor PAST an entry (the end of the song, where it opens; just
   * after the note entered; an empty song) ✕ writes a NEW note at the pitch
   * cursor, of the chosen duration (if it fits in the measure), and the
   * cursor goes past it — so ✕ ✕ ✕ writes a melody. With the cursor ON an
   * entry (← onto it), the pitch at the pitch cursor goes on it (a rest
   * becomes that note; a note gains it as a chord tone — a creature's single
   * note moves there) or, already there, comes off (the last pitch off
   * leaves a rest). The designer's ruling, 2026-11-24.
   */
  cross() {
    if (this._palette.dotSelected) return this.toggleDot();
    if (this._palette.tieSelected) return this.toggleTie();
    if (this._onEntry(this._activeModel()) === null) return this.insertNote();
    return this._act((m) => this._togglePitch(m, this.pitchCursor));
  }

  /**
   * The index of the entry the edit cursor stands ON (stepped onto with ←/→
   * or a click: the cursor at it, it selected), else null: the cursor is
   * past an entry — just after the one entered, at the end of the song (where
   * a song opens), or the song is empty — so ✕ writes a new note there.
   */
  _onEntry(model) {
    const i = model._selectedIndex;
    if (i === null || i >= model._notes.length || model._cursorPosition !== i) return null;
    return i;
  }

  /**
   * A note at the pitch cursor (in the key), of the chosen duration (default
   * the palette's), at the edit cursor — refused, saying why, when it won't
   * fit in what is left of the measure. It sounds. ✕ past an entry calls
   * it; L2+✕ / ⇧Enter call it ON an entry too, so the note goes in BEFORE
   * that entry (the cursor then past the new note, so ✕ goes on writing
   * there); past the end it appends, as ✕.
   */
  insertNote(length = this._palette.activeLength) {
    return this._act((model) => {
      if (!this._fits(model, model._cursorPosition, length, 'that note')) return false;
      this._enter(model, keyPitch(this.pitchCursor, this._keySignature), length);
      return true;
    });
  }

  _togglePitch(model, position) {
    const i = this._target(model);
    if (i === null) return false;
    const entry = model._notes[i];
    const length = entryLength(entry);
    const pitch = keyPitch(position, this._keySignature);
    if (isRestEntry(entry)) {
      model._notes[i] = { pitch, ...entry };
      this._emitChange();
      this._sound(pitch);
      return true;
    }
    const members = membersOf(entry);
    const at = members.findIndex((n) => staffPitch(n.pitch) === position);
    if (at >= 0) {
      const rest = members.filter((_, k) => k !== at);
      if (rest.length === 0) {
        model._notes[i] = { length };
      } else {
        model._notes[i] = rest.length === 1 ? rest[0] : rest;
      }
    } else if (!this._polyphonic) {
      model._notes[i] = { ...members[0], pitch };
    } else {
      const same = members.find((n) => midiOf(n.pitch) === midiOf(pitch));
      if (same) {
        this._status(
          `${pitchName(same.pitch)} is already in the chord: a chord holds a pitch once`
        );
        return false;
      }
      model._notes[i] = [...members, { pitch, length }].sort(
        (a, b) => midiOf(a.pitch) - midiOf(b.pitch)
      );
    }
    this._emitChange();
    // A pitch went on (a chord tone, a creature's moved note); one taken off
    // is silent
    if (at < 0) this._sound(pitch);
    return true;
  }

  /**
   * The dots of the entry at the cursor, a step along none → one dot → two
   * dots (a double dot) → none. A dot more must fit in its measure; when a
   * second dot doesn't, the step goes back to none (so ✕ can always take
   * the dot off again) and says why.
   */
  toggleDot() {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      const { base, dots } = splitLength(entryLength(model._notes[i]));
      let next = dots >= MAX_DOTS ? 0 : dots + 1;
      const what = next === 2 ? 'a second dot' : 'the dotted value';
      if (next > 0 && !this._fits(model, i, joinLength(base, next), what)) {
        if (next === 1) return false;
        next = 0;
        this._status(`${this.status} — the dot comes off`);
      }
      model.setDuration(i, joinLength(base, next));
      this._emitChange();
      return true;
    });
  }

  /**
   * ✕ with the tie chosen (or t): the note under the pitch cursor — in a
   * chord, that one note: ties are per note — tied on to the same pitch in
   * the next entry, or, already tied there, untied. Refused (with why)
   * when there is no note under the pitch cursor, or the next entry has no
   * note of that exact pitch (a tie joins one pitch to itself).
   */
  toggleTie() {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      const position = this.pitchCursor;
      const entry = model._notes[i];
      const note = isRestEntry(entry)
        ? null
        : membersOf(entry).find((n) => staffPitch(n.pitch) === position);
      if (!note) {
        this._status('No note under the pitch cursor to tie');
        return false;
      }
      const nextEntry = model._notes[i + 1];
      const partner =
        nextEntry && !isRestEntry(nextEntry)
          ? membersOf(nextEntry).find((n) => n.pitch === note.pitch)
          : null;
      if (tiesOn(note) && partner && tiedFrom(partner)) {
        setTie(note, tiedFrom(note), false);
        setTie(partner, false, tiesOn(partner));
      } else {
        if (!partner) {
          const what = nextEntry ? 'the next entry has' : 'there is';
          this._status(`Nothing to tie to: ${what} no ${pitchName(note.pitch)} after it`);
          return false;
        }
        setTie(note, tiedFrom(note), true);
        setTie(partner, true, tiesOn(partner));
      }
      this._emitChange();
      return true;
    });
  }

  /**
   * L2+L1 / R2+R1: the entry at the cursor a value shorter (-1) or longer
   * (+1) — the palette's direction (32nd … whole) — keeping its dots;
   * longer must fit.
   */
  stepNoteDuration(step) {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      const { base, dots } = splitLength(entryLength(model._notes[i]));
      const at = DURATIONS.findIndex((d) => d.length === base);
      const next = DURATIONS[at + step];
      if (at < 0 || !next) {
        this._status(step > 0 ? 'Already the longest value' : 'Already the shortest value');
        return false;
      }
      const newLength = joinLength(next.length, dots);
      if (step > 0 && !this._fits(model, i, newLength, 'the longer value')) return false;
      model.setDuration(i, newLength);
      this._emitChange();
      return true;
    });
  }

  /**
   * □ / Delete: a note (or chord) at the cursor becomes a rest of its
   * value; a rest goes altogether.
   */
  erase() {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      const entry = model._notes[i];
      if (!isRestEntry(entry)) {
        model._notes[i] = { length: entryLength(entry) };
      } else {
        const entering = this._isEntering(model);
        model.removeNote(i);
        if (model._notes.length === 0) {
          model._selectedIndex = null;
        } else if (entering) {
          // The rest just entered: take it back, as a backspace would
          model._cursorPosition = i;
          model._selectedIndex = i > 0 ? i - 1 : 0;
        } else if (model._selectedIndex >= model._notes.length) {
          this._cursorToEnd(model);
        }
      }
      this._emitChange();
      return true;
    });
  }

  /**
   * L2 + ↑/↓ (⇧↑/⇧↓): the note under the pitch cursor a step sharper (+1)
   * or flatter (-1) through flat, natural, sharp — never onto a pitch the
   * chord already holds.
   */
  stepAccidental(step) {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      const position = this.pitchCursor;
      const entry = model._notes[i];
      const members = isRestEntry(entry) ? [] : membersOf(entry);
      const note = members.find((n) => staffPitch(n.pitch) === position);
      if (!note) {
        this._status('No note under the pitch cursor to change');
        return false;
      }
      const rung = ACCIDENTAL_LADDER.indexOf(accidentalOf(note.pitch)) + step;
      const next = ACCIDENTAL_LADDER[rung];
      if (next === undefined || Math.abs(rung - NATURAL_RUNG) > STEP_REACH) {
        this._status(step > 0 ? 'Already sharp' : 'Already flat');
        return false;
      }
      const pitch = withAccidental(note.pitch, next);
      const clash = members.find((n) => n !== note && midiOf(n.pitch) === midiOf(pitch));
      if (clash) {
        this._status(`${pitchName(pitch)} would sound ${pitchName(clash.pitch)} again`);
        return false;
      }
      note.pitch = pitch;
      this._emitChange();
      this._sound(pitch);
      return true;
    });
  }

  /**
   * # / b / n: that accidental on the note under the pitch cursor (no note
   * there: on every note at the cursor).
   */
  setAccidental(accidental) {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null || isRestEntry(model._notes[i])) return false;
      const note = membersOf(model._notes[i]).find((n) => staffPitch(n.pitch) === this.pitchCursor);
      if (note) note.pitch = withAccidental(note.pitch, accidental);
      else model.setAccidental(i, accidental);
      this._emitChange();
      if (note) this._sound(note.pitch);
      return true;
    });
  }

  /** + / −: the entry at the cursor a half step up (+1) / down (-1). */
  transpose(step) {
    return this._act((model) => {
      const i = this._target(model);
      if (i === null) return false;
      if (step > 0) model.transposeUp(i);
      else model.transposeDown(i);
      this._emitChange();
      return true;
    });
  }

  /** ←/→: the edit cursor through time (past the end it rests on the last entry). */
  moveCursor(dir) {
    return this._act((model) => {
      if (dir < 0) {
        model.moveCursor('left');
        if (model._cursorPosition < model._notes.length) {
          model._selectedIndex = model._cursorPosition;
        }
        return true;
      }
      if (this._isEntering(model) && model._cursorPosition < model._notes.length) {
        // Just after the selected entry: the next one is the one at the cursor
        model._selectedIndex = model._cursorPosition;
        return true;
      }
      model.moveCursor('right');
      if (model._cursorPosition < model._notes.length) {
        model._selectedIndex = model._cursorPosition;
      } else {
        this._cursorToEnd(model);
      }
      return true;
    });
  }

  /** ↑/↓: the pitch cursor a staff line / space up (+1) or down (-1). */
  movePitchCursor(step) {
    return this._act(() => {
      const i = this._activeVoiceIndex;
      this._pitchCursors[i] = stepStaffPitch(this.pitchCursor, step, this._activeClef());
      return true;
    });
  }

  /** Share / Tab: the other staff of a grand staff. */
  switchStaff(dir = 1) {
    if (!this._isGrandStaff) return false;
    return this._act(() => {
      const count = this._voiceModels.length;
      this._activeVoiceIndex = (this._activeVoiceIndex + dir + count) % count;
      return true;
    });
  }

  /** △ / Space: play, or stop what plays. */
  togglePlay() {
    if (this._playing) this.stop();
    else this.play();
  }

  /** Engrave the score now (and drop any pending keyboard render). */
  _renderStaff() {
    this._cancelRenderFrame();
    // The renderer fits each engraving to the staff's width at the time.
    this._engravedWidth = this._staffEl.clientWidth;
    this._resized = false;
    this._renderer.render(this._buildRenderJSON());
    this._renderedRevision = this._revision;
    const svg = this._renderer.getSvgElement();
    this._decoratedSvg = svg;
    if (!svg) return;
    this._decorate(svg);
    // A fresh SVG has no playback highlight; until the next playback frame
    // re-lights it, show the note it was on.
    if (this._playing && this._playbackAt) {
      const { beat, voiceId } = this._playbackAt;
      this._renderer.setPlaybackPosition(beat, { voiceId });
    }
  }

  /** Bring the staff up to date on the next animation frame (keyboard input). */
  _requestRender() {
    if (this._renderFrameId != null) return;
    if (typeof requestAnimationFrame !== 'function') {
      this._flushRender();
      return;
    }
    this._renderFrameId = requestAnimationFrame(() => {
      this._renderFrameId = null;
      this._flushRender();
    });
  }

  /**
   * Bring the staff up to date now, doing only what changed: re-engrave after
   * an edit or a change of the staff's width, redraw the overlay after a
   * selection/cursor/voice move, nothing otherwise.
   */
  _flushRender() {
    this._cancelRenderFrame();
    const svg = this._renderer.getSvgElement();
    if (!svg || this._resized || this._revision !== this._renderedRevision) {
      this._renderStaff();
    } else if (this._viewKey() !== this._shownView) {
      this._drawSelection();
    }
  }

  /**
   * Re-engrave when the staff's width changes. The renderer's own observer
   * re-engraved WITHOUT the overlay — the selection and cursor vanished and
   * a click on a note appended one, until the next key — so the editor
   * watches the width itself and re-engraves through the keyboard path:
   * decorated, at most once a frame. A change under 2 px is observer noise
   * (sub-pixel layout jitter), skipped as the renderer skipped it.
   */
  _observeStaffWidth() {
    if (typeof ResizeObserver === 'undefined') return;
    this._resizeObserver = new ResizeObserver(() => {
      const width = this._staffEl.clientWidth;
      if (!width || Math.abs(width - this._engravedWidth) < 2) return;
      this._resized = true;
      this._requestRender();
    });
    this._resizeObserver.observe(this._staffEl);
  }

  _cancelRenderFrame() {
    if (this._renderFrameId == null) return;
    cancelAnimationFrame(this._renderFrameId);
    this._renderFrameId = null;
  }

  /** The overlay's inputs: active voice, its selection and its cursors. */
  _viewKey() {
    const model = this._activeModel();
    const pitch = this._pitchCursors[this._activeVoiceIndex];
    return `${this._activeVoiceIndex}:${model._selectedIndex}:${model._cursorPosition}:${pitch}`;
  }

  // ── Interaction overlay ────────────────────────────────────────────

  /**
   * The note/chord/rest elements of a voice, in document order, each with its
   * staff-local X and the staff group (system) it sits in — a long song
   * wraps onto several systems, one group per voice each. Document order matches the model's flat note order (the
   * editor emits no tuplets or markers), so this indexes rests correctly —
   * which the renderer's playback metrics deliberately do not.
   */
  _voiceEntries(svg, voiceId) {
    const entries = [];
    svg.querySelectorAll(`[data-voice-id="${voiceId}"]`).forEach((group) => {
      group.querySelectorAll('.note, .rest').forEach((el) => {
        entries.push({ el, x: this._elX(el), group });
      });
    });
    return entries;
  }

  /** Staff-local X from an element's `translate(x, y)` transform. */
  _elX(el) {
    const t = (el.getAttribute && el.getAttribute('transform')) || '';
    const m = t.match(/translate\(\s*([-\d.]+)/);
    return m ? parseFloat(m[1]) : 0;
  }

  _decorate(svg) {
    // Stamp a document-order index and wire click-to-select on every voice's
    // notes/chords/rests, so selection maps back to the exact model position.
    this._entries = {};
    this._voiceIds().forEach((vid) => {
      const entries = this._voiceEntries(svg, vid);
      this._entries[vid] = entries;
      entries.forEach(({ el }, idx) => {
        el.setAttribute('data-note-index', String(idx));
        el.style.cursor = 'pointer';
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          const vIndex = this._voiceIds().indexOf(vid);
          if (vIndex >= 0) this._activeVoiceIndex = vIndex;
          const m = this._activeModel();
          m._selectedIndex = idx;
          m._cursorPosition = idx;
          this._flushRender();
        });
      });
    });

    this._cursorLine = null;
    this._pitchCursorEl = null;
    this._drawSelection();
  }

  /**
   * The selection highlight and edit cursor of the active voice, replacing
   * the ones drawn before — so a move redraws them without re-engraving, and
   * the result is the same DOM a full render would leave.
   */
  _drawSelection() {
    const svg = this._decoratedSvg;
    svg.querySelectorAll('.note-selected').forEach((el) => el.classList.remove('note-selected'));
    if (this._cursorLine) this._cursorLine.remove();
    this._cursorLine = null;

    const activeId = this._activeVoiceId();
    const model = this._activeModel();
    const entries = this._entries[activeId] || [];

    // Selection highlight.
    if (model._selectedIndex !== null && entries[model._selectedIndex]) {
      entries[model._selectedIndex].el.classList.add('note-selected');
    }

    // Edit cursor: a vertical line at the insertion point in the active voice,
    // on the system (line of music) the insertion point is on.
    const group = this._cursorGroup(svg, entries, model._cursorPosition, activeId);
    if (group) {
      const cursorX = this._cursorX(entries, model._cursorPosition, group);
      const cursor = document.createElementNS(SVG_NS, 'line');
      cursor.setAttribute('x1', cursorX);
      cursor.setAttribute('y1', '-4');
      cursor.setAttribute('x2', cursorX);
      cursor.setAttribute('y2', '104');
      cursor.setAttribute('class', 'cursor-line');
      cursor.setAttribute('stroke', '#44ff88');
      cursor.setAttribute('stroke-width', '2');
      cursor.setAttribute('opacity', '0.6');
      group.appendChild(cursor);
      this._cursorLine = cursor;
    }
    this._drawPitchCursor(svg, entries, model, activeId);
    this._shownView = this._viewKey();
    if (this._revealPending) this._revealCursor(entries, model._selectedIndex);
  }

  /**
   * The pitch cursor: a ring on the staff line / space at the edit cursor's
   * entry (filled when a pitch of that entry sits there), dashed ledger
   * lines out to it beyond the staff, and the pitch named beside it — what
   * ✕ would put on (or take off).
   */
  _drawPitchCursor(svg, entries, model, voiceId) {
    if (this._pitchCursorEl) this._pitchCursorEl.remove();
    this._pitchCursorEl = null;
    // ON an entry: centred on its heads (the renderer centres them on its
    // x). Past one: where ✕ writes the new note — past the final note, or on
    // the insertion line mid-song
    const on = this._onEntry(model);
    const selected = on !== null ? entries[on] : null;
    const group = selected
      ? selected.group
      : this._cursorGroup(svg, entries, model._cursorPosition, voiceId);
    if (!group) return;
    const atEnd = model._cursorPosition >= model._notes.length;
    const x = selected
      ? selected.x
      : this._cursorX(entries, model._cursorPosition, group) + (atEnd ? 18 : 0);
    const position = this.pitchCursor;
    const y = pitchToStaffY(position, this._activeClef());
    const entry = on !== null ? model._notes[on] : null;
    const onNote =
      entry && !isRestEntry(entry)
        ? membersOf(entry).find((n) => staffPitch(n.pitch) === position)
        : null;

    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', `pitch-cursor${onNote ? ' on-note' : ''}`);
    g.setAttribute('pointer-events', 'none');
    const add = (tag, attrs) => {
      const el = document.createElementNS(SVG_NS, tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
      g.appendChild(el);
      return el;
    };
    // Ledger guides from the staff out to a position beyond it (lines at
    // 10..90; ledger lines every 20 past them)
    for (let ly = -10; ly >= y - 1; ly -= 20) {
      add('line', { class: 'pitch-cursor-ledger', x1: x - 16, x2: x + 16, y1: ly, y2: ly });
    }
    for (let ly = 110; ly <= y + 1; ly += 20) {
      add('line', { class: 'pitch-cursor-ledger', x1: x - 16, x2: x + 16, y1: ly, y2: ly });
    }
    add('rect', {
      class: 'pitch-cursor-ring',
      x: x - 15,
      y: y - 10,
      width: 30,
      height: 20,
      rx: 10,
    });
    const label = add('text', { class: 'pitch-cursor-label', x: x + 20, y: y + 6 });
    label.textContent = pitchName(onNote ? onNote.pitch : keyPitch(position, this._keySignature));
    group.appendChild(g);
    this._pitchCursorEl = g;
  }

  /** The staff group (system) of the active voice the cursor is drawn on. */
  _cursorGroup(svg, entries, cursorPosition, voiceId) {
    if (entries[cursorPosition]) return entries[cursorPosition].group;
    if (entries.length) return entries[entries.length - 1].group; // past the final note
    return svg.querySelector(`[data-voice-id="${voiceId}"]`);
  }

  /**
   * Scroll the edit cursor (else the selected note) into sight after the
   * user moved or edited: a long song wraps onto systems below the modal's
   * fold. The cursor spans its whole staff, so the staff comes into view.
   */
  _revealCursor(entries, selectedIndex) {
    this._revealPending = false;
    const target = this._cursorLine || (entries[selectedIndex] && entries[selectedIndex].el);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /**
   * Convert a click event to a staff-local Y in the given staff group's
   * coordinate space. Uses the SVG CTM in real browsers (handles scale and
   * translate exactly); falls back to viewBox + bounding-rect math minus the
   * staff group's translate offset where the CTM API is unavailable (e.g.
   * jsdom). Returns null if no mapping can be derived.
   */
  _clickToStaffY(e, svg, group) {
    if (typeof svg.createSVGPoint === 'function' && typeof group.getScreenCTM === 'function') {
      const ctm = group.getScreenCTM();
      if (ctm) {
        const pt = svg.createSVGPoint();
        pt.x = e.clientX;
        pt.y = e.clientY;
        return pt.matrixTransform(ctm.inverse()).y;
      }
    }
    const rect = svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
    if (!rect) return null;
    const vb = svg.viewBox && svg.viewBox.baseVal;
    const scaleY = vb && vb.height && rect.height ? vb.height / rect.height : 1;
    const svgY = (e.clientY - rect.top) * scaleY;
    return svgY - this._groupTranslateY(group);
  }

  /** Parse the `translate(x, y)` Y offset from a staff group's transform. */
  _groupTranslateY(group) {
    const transform = group.getAttribute && group.getAttribute('transform');
    const match = transform && transform.match(/translate\(\s*[-\d.]+\s*,\s*([-\d.]+)\s*\)/);
    return match ? parseFloat(match[1]) : 0;
  }

  /** Staff-local X for the cursor at the given position among voice entries. */
  _cursorX(entries, cursorPosition, group = null) {
    if (entries.length === 0) {
      // An empty staff: just past its clef / key / time signature
      const furniture = group
        ? [...group.children].filter((c) =>
            /\b(clef|key-signature|time-signature)\b/.test(c.getAttribute('class') || '')
          )
        : [];
      const last = furniture[furniture.length - 1];
      return last ? this._elX(last) + 50 : 30;
    }
    if (entries[cursorPosition]) return entries[cursorPosition].x - 12; // insertion point
    return entries[entries.length - 1].x + 24; // past the final note
  }

  _handleStaffClick(e) {
    const svg = this._renderer.getSvgElement();
    if (!svg) return;
    // Clicks on a note are handled by the per-note select handler.
    if (e.target.closest('[data-note-index]')) return;

    // The system (line of music) clicked: of the active voice's staff
    // groups, the one whose middle line is nearest the click.
    const activeId = this._activeVoiceId();
    let localY = null;
    svg.querySelectorAll(`[data-voice-id="${activeId}"]`).forEach((group) => {
      const y = this._clickToStaffY(e, svg, group);
      if (y === null) return;
      if (localY === null || Math.abs(y - STAFF_MIDDLE_Y) < Math.abs(localY - STAFF_MIDDLE_Y)) {
        localY = y;
      }
    });
    if (localY === null) return;

    // The pitch cursor goes to the line / space clicked; a click puts a note
    // of the palette's duration there AT THE EDIT CURSOR (it must fit, as a
    // rest must); a ⇧-click puts the pitch on / off the entry at the cursor.
    const position = yToPitch(localY, this._activeClef());
    this._pitchCursors[this._activeVoiceIndex] = position;
    if (e.shiftKey && this._polyphonic) {
      this._act((model) => this._togglePitch(model, position));
      this._flushRender();
      return;
    }
    this._act((model) => {
      const length = this._palette.activeLength;
      if (!this._fits(model, model._cursorPosition, length, 'that note')) return false;
      this._enter(model, keyPitch(position, this._keySignature), length);
      return true;
    });
    this._flushRender();
  }

  /**
   * The cursor sits just after the selected entry — where entering one
   * leaves it (the new entry selected, the next one going after it).
   */
  _isEntering(model) {
    return model._selectedIndex !== null && model._cursorPosition === model._selectedIndex + 1;
  }

  _handleKeyDown(e) {
    // Shortcuts of the browser / OS and the modal's (⌘Z) are not the staff's:
    // Cmd+R must not also enter a rest, Cmd+B a flat.
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        e.preventDefault();
        this.moveCursor(e.key === 'ArrowLeft' ? -1 : 1);
        break;
      case 'ArrowUp':
      case 'ArrowDown': {
        e.preventDefault();
        const step = e.key === 'ArrowUp' ? 1 : -1;
        if (e.shiftKey) this.stepAccidental(step);
        else this.movePitchCursor(step);
        break;
      }
      case 'Enter':
        e.preventDefault();
        // ⇧Enter (the pad's L2+✕): a new note before the entry the cursor is on
        if (e.shiftKey) this.insertNote();
        else this.cross();
        break;
      case 'Tab':
        if (this._isGrandStaff) {
          e.preventDefault();
          this.switchStaff(e.shiftKey ? -1 : 1);
        }
        break;
      case '+':
      case '=':
        this.transpose(1);
        break;
      case '-':
        this.transpose(-1);
        break;
      case '.':
        this.toggleDot();
        break;
      case 't':
        this.toggleTie();
        break;
      case 'Delete':
      case 'Backspace': {
        e.preventDefault();
        const model = this._activeModel();
        if (model._selectedIndex !== null) {
          this.erase();
        } else if (model._cursorPosition > 0) {
          // Nothing selected: a text editor's backspace, the entry before goes
          this._act((m) => {
            m.removeNote(m._cursorPosition - 1);
            m.moveCursor('left');
            this._emitChange();
            return true;
          });
        }
        break;
      }
      case '#':
      case 'b':
      case 'n':
        this.setAccidental(e.key === 'n' ? '' : e.key);
        break;
      case 'r':
        this.insertRest();
        break;
      case ' ':
        // Play / stop, as in notation programs (and the controller's △)
        e.preventDefault();
        this.togglePlay();
        break;
      default: {
        // A duration key makes that the chosen duration and enters a rest
        // of it (2 = 32nd … 7 = whole; the pitch goes on with Enter / ✕)
        const length = this._palette.handleKeyPress(e.key);
        if (length) this.insertRest(length);
        break;
      }
    }
  }

  // ── Playback ───────────────────────────────────────────────────────

  /**
   * Play the song — a grand staff's two staves together — through the
   * injected player (if any), with a visual cursor via the renderer on the
   * active staff. Quarter note = one beat (basis 4), so the audio and the
   * cursor share a timebase. Restarts if already playing. A grand staff
   * hands the player its voices (`play({ voices, tempo, basis })`), a
   * single staff its notes (`play({ data, tempo, basis })`).
   */
  play() {
    if (this._playing) this.stop();
    const voices = this._voiceModels.map((m) => m.toSongArray());
    if (!voices.some((v) => v.length)) return;
    this._playing = true;

    if (this._player && typeof this._player.play === 'function') {
      const args = this._isGrandStaff
        ? {
            voices: this._voiceIds().map((id, i) => ({ id, notes: this._canonicalNotes(i) })),
            tempo: this._tempo,
            basis: 4,
          }
        : { data: voices[0], tempo: this._tempo, basis: 4 };
      try {
        this._player.play(args);
      } catch {
        // Audio is optional; a player failure must not break the editor.
      }
    }

    this._animateCursor(voices);
  }

  /** Whether Play is sounding the song now. */
  get isPlaying() {
    return this._playing;
  }

  /** Stop audio and the playback cursor. */
  stop() {
    this._playing = false;
    this._playbackAt = null;
    if (this._rafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
    }
    this._rafId = null;
    if (this._player && typeof this._player.stop === 'function') {
      try {
        this._player.stop();
      } catch {
        // ignore
      }
    }
    if (this._renderer) this._renderer.setPlaybackPosition(null);
  }

  /** Drive the renderer's playback cursor across the song in real time. */
  _animateCursor(voices) {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    if (!raf) return; // no animation host (e.g. jsdom); audio still plays
    const now = () =>
      typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
    const totalBeats = Math.max(
      ...voices.map((data) =>
        data.reduce((sum, e) => sum + fractionToQuarterBeats(entryLength(e)), 0)
      )
    );
    const activeId = this._activeVoiceId();
    const beatsPerMs = this._tempo / 60 / 1000;
    const start = now();
    const step = () => {
      if (!this._playing) return;
      const beat = (now() - start) * beatsPerMs;
      if (beat >= totalBeats) {
        this.stop();
        return;
      }
      this._playbackAt = { beat, voiceId: activeId };
      if (this._renderer) this._renderer.setPlaybackPosition(beat, { voiceId: activeId });
      this._rafId = raf(step);
    };
    this._rafId = raf(step);
  }

  /**
   * Switch single-staff clef at runtime (Auto -> null). Re-renders.
   * @param {string|null} clef
   */
  setClef(clef) {
    this._clefOverride = clef;
    this._renderStaff();
  }

  dispose() {
    this.stop();
    this._cancelRenderFrame();
    if (this._statusTimer) clearTimeout(this._statusTimer);
    this._statusTimer = null;
    if (this._controlsEl) this._controlsEl.remove();
    this._controlsEl = null;
    this._statusEl = null;
    if (this._resizeObserver) this._resizeObserver.disconnect();
    if (this._renderer) this._renderer.clear();
    if (this._container) this._container.innerHTML = '';
  }
}
