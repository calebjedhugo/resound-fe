import { worldNow, worldTempo, E25_ON } from 'core/worldTime';
import * as THREE from 'three';
import ListeningManager from 'core/ListeningManager';
import { evaluatePhrasesCached, TOL_BEATS, PHRASE_GAP_BEATS } from 'core/phraseMatching';
import SongMatcher from 'core/SongMatcher';
import { soundingBeats } from 'core/noteBeats';
import gameState from 'core/GameState';
import { getDistance } from 'core/utils';
import { WORLD_SCALE, ELEVATION_HEIGHT, PLAYER_COLLISION_RADIUS } from 'core/constants';
import { midiOf } from 'core/messiaenColour';
import isSounding, { rangeOf } from 'core/sounding';

import NotationDisplay from 'ui/NotationDisplay';
import Entity from 'entities/Entity';
import { bindAreaLight, createGateMaterial } from 'entities/EntityLook';
import { midiOf as pitchMidi } from 'core/pitch';
import { creatureKey } from 'core/gateSides';
import WorldMemory from 'core/WorldMemory';

/** E25 (round 28): what makes a creature put back the one that was taken: its song */
const songKey = (creature) => JSON.stringify(creature.song);

// round 23 knobs (comparisons only; see _e25Watch)
const E25_ENV = (typeof process !== 'undefined' && process.env) || {};
const E25_SEEN = E25_ENV.E25SEEN || 'placed';
const E25_HELD_OUT = E25_ENV.E25HELD === 'out';
// round 25 knobs (comparisons only): E25R24=1 = round 24's code for the three E25 fixes (the door
// mirror freezes a second time, the watch hushes creatures of the partner face's area too, the hush
// flash is white for a numeric colour); E19FILTER=capture = blind test 15's reading of E19's
// comparison (each set filtered when it is captured, not both again when compared)
const E25_R24 = E25_ENV.E25R24 === '1';
const E19_FILTER_CAPTURE = E25_ENV.E19FILTER === 'capture';

// prototype knob (round 19): E23=0 turns the sides rule off, for comparisons
// round 20: E23 (sides) RETIRED by E25; E23=1 turns it back on, for comparisons
const E23_ON = typeof process !== 'undefined' && process.env && process.env.E23 === '1';

// E17 PROTOTYPE knobs (env for sims)
const ENV = (typeof process !== 'undefined' && process.env) || {};
export const CHORD_SETTLE_BEATS = Number(ENV.E17_SETTLE || 1);
export const CHORD_REFLASH_BEATS = 1;
// E18 PROTOTYPE: an OPEN gate broken by a voice joining closes quietly
export const E18 = ENV.E18 !== '0';
// E20 PROTOTYPE: a gate a wrong note closes keeps its lockout and its flash
export const E20 = ENV.E20 !== '0';

/** Every pitch a song names, as MIDI (chords, voices, rests skipped). */
function songMidis(song) {
  const out = new Set();
  const walk = (x) => {
    if (!x) return;
    if (Array.isArray(x)) {
      x.forEach(walk);
      return;
    }
    if (x.voices) {
      x.voices.forEach((v) => walk(v.notes));
      return;
    }
    if (x.pitch) {
      const m = pitchMidi(x.pitch);
      if (Number.isFinite(m)) out.add(m);
    }
  };
  walk(song);
  return out;
}

// Every gate is the same box: it fills its 3x3 cell when closed. ONE
// geometry serves every gate in every area, flagged `userData.shared` so
// Entity.dispose leaves it alone; each gate keeps its OWN material (its
// fade, charge, red and open frame are its own: entities/EntityLook).
const GATE_GEOMETRY = new THREE.BoxGeometry(3, 3, 3);
GATE_GEOMETRY.userData.shared = true;

class Gate extends Entity {
  // How long heard notes stay eligible for matching (must comfortably exceed
  // the longest target phrase at the slowest supported tempo)
  static CAPTURE_RETENTION_MS = 30000;

  // How late (beats) the next loop's first note may be past where it is
  // due — the end of the last loop (plus the song's leading rest) — and the
  // door still count the loop as going on. Covers the matcher's tolerance
  // and a frame or two of timers. (A stall is covered too: a lapse must
  // still be there on the gate's next update before it closes.)
  static LOOP_LATE_BEATS = 0.25;

  // A gate rebuilt open after its area was pruned (core/WorldMemory) can
  // only hear a whole loop again from the next loop's start: it stays open
  // this many of its song's spans for one to land.
  static REBUILT_GRACE_LOOPS = 2;

  // While a correct performance is underway, the closed shell FADES from
  // opaque to FULLY transparent in step with the song's own progress — a
  // literal preview of the open state being earned, whose rate depends on
  // the song's length (designer's call, 2026-07-10). The shell reaches
  // full transparency as the song ends and the gate opens moments later
  // (after the trailing-silence beat). A wrong note snaps it back to solid.
  // This recovery rate governs only the snap-back / lapse easing.
  static FADE_RECOVER_RATE_PER_S = 4;

  // Wrong-note LOCKOUT (ruled 2026-07-16): a mismatch voids the attempt AND
  // deafens the gate for this long — notes played during the lockout are not
  // heard at all. So a correct song can never ride in behind wrong notes:
  // the target must START clean (trailing extras remain fine, since a
  // completion fires the moment the target's own span elapses). The red
  // flash decays over exactly this window — wordless "wait" feedback that
  // ends when the gate is listening again.
  static MISMATCH_LOCKOUT_MS = 1500;

  // round 24: how long an open gate shows its edges in the colour of a creature it hushed (s)
  static HUSH_FLASH_S = 1.2;

  // No note is longer than this (a whole note at the slowest tempo the
  // game plays, with room): older heard notes have stopped sounding
  static LONGEST_NOTE_MS = 8000;

  constructor(position, data = {}) {
    super('gate', position, data);

    // Validate required data — accept flat array or voices object
    const validArray = Array.isArray(data.song) && data.song.length > 0;
    const validVoices = data.song && !Array.isArray(data.song) && Array.isArray(data.song.voices);
    if (!validArray && !validVoices) {
      throw new Error('Gate requires a song array');
    }

    this.requiredSong = data.song;
    // The song's total span in beats drives the listening fade: the shell
    // reaches full transparency exactly as the performance completes.
    this._songBeats = SongMatcher.targetTimeline(data.song).totalBeats || 4;
    if (data.mode === 'chord') this._songBeats = CHORD_SETTLE_BEATS;
    // Meter/key drive the notation's measure barlines (see NotationDisplay).
    this.timeSignature = data.timeSignature;
    this.keySignature = data.keySignature;
    // Portal identity (see puzzles/schema.md "Gate Links"): a linked gate is
    // a door into another puzzle. PortalManager watches these.
    this.gateId = data.id || null;
    this.facing = data.facing || 'north';
    this.link = data.link || null;
    this.gridPosition = data.gridPosition || null;
    this.audibleRange = data.audibleRange || 15; // Same as creatures by default
    // E22 (round 18): a gate may hear only NEAR itself: a source of its own area (or arriving through
    // one of its area's other doors) counts only within min(the source's range, earRange) of this
    // face. The door's other face hears its own side by its own rule (shared ears). Unset: Infinity
    // (every gate today)
    this.earRange = Number.isFinite(data.earRange) && data.earRange > 0 ? data.earRange : Infinity;
    // A permanently-open face (see puzzles/schema.md "Gate Links"): passable
    // forever, never closes — the unlocked side of a one-way door, or an
    // escape hatch. Its partner face can still be song-locked.
    this.alwaysOpen = Boolean(data.alwaysOpen);
    // E26 (round 22): a linked pair whose faces both say `turns: true` maps by the turn between their
    // authored facings (PortalManager.doorTurn); else by translation (every older level)
    this.turns = Boolean(data.turns);
    // E17: a chord gate opens while exactly its chord sounds in its ear
    this.mode = data.mode === 'chord' ? 'chord' : 'timed';
    this._missing = []; // E25 (round 28): the songs of the keys taken from it since it opened
    if (this.mode === 'chord') {
      this._chordSet = songMidis(data.song);
      this._chordSinceBeat = null;
      this._chordHeld = false;
      this._wrongLastHeard = new Map(); // midi -> beat last heard (kept for tests; round 17: by creature below)
      // round 17 (row 28): a wrong voice is remembered by its CREATURE: the beat it was last in this
      // gate's ear (within its range, not in the pole), sounding or between notes; it re-flashes the
      // closed gate only after it has been out of the ear for more than CHORD_REFLASH_BEATS (a moving
      // line in the ear flashes once, not at every note it re-sounds)
      this._srcLastInEar = new Map();
      this._wrongSrcNow = new Map();
      this._inEarNow = new Set();
      this._heardNow = new Set();
    }
    // E23 (round 19): the gate's SIDES (core/gateSides). Until the player first stands in its box it
    // hears everything live, as ever. From then on it hears live only the side the player stands on;
    // every other side as it was when the player left it (`_frozen`: side id -> the keys of the
    // creatures it then counted there: the voices of its last WHOLE state (`_whole`, every creature
    // in a completed take or a held chord since it last opened) if it was open, else the ones it
    // counted then (`_heardLast` for a timed gate: did the creature's latest note reach it?).
    this._engaged = false;
    this._pside = undefined;
    this._frozen = new Map();
    this._whole = new Set();
    this._heardLast = new Map();
    this._lastSide = new WeakMap();
    this.isOpen = this.alwaysOpen;
    // Arriving through this gate ends the demo: the crossing callback shows
    // the "thanks for playing" overlay (see puzzles/schema.md "Gate Links").
    this.ending = Boolean(data.ending);
    // Open while its song loops (ruled 2026-11-25): until when the next
    // loop must begin (ms; Infinity = opened by fiat, open() called
    // directly; -Infinity = nothing of its own holds it), and whether a
    // lapse was already seen on an earlier update (isHeldOpen, update)
    this._holdUntilMs = this.alwaysOpen ? Infinity : -Infinity;
    this._lapseSeen = false;
    this._inProgress = false;
    this._fade = 0;
    this._lockoutUntilMs = 0;
    // Waking into a song (ruled 2026-11-29): from a lockout until what it
    // hears next pauses (or it opens), a wrong note is QUIET — no flash, no
    // new lockout, only what it heard dropped. A gate that wakes mid-song
    // can only hear that song from partway through; it waits for the song's
    // next start instead of calling the middle wrong. `_lastSoundEndMs`:
    // when the latest sound it was in range of (deaf or not) stops.
    this._wakingIntoSong = false;
    this._lastSoundEndMs = -Infinity;
    // How many times this gate has opened (the storm strikes on each:
    // entities/EnvironmentLook), and the area whose creatures light it
    this.openings = 0;
    this._litBy = null;

    // Listening state
    this.capturedNotes = [];
    this.listeningStartTime = worldNow();

    this.createMesh();
    this._createNotationDisplay();
    if (this.alwaysOpen) this._applyLook();

    // Register with ListeningManager
    ListeningManager.registerListener(this);
  }

  /**
   * Mesh-only closed-gate look (no entity, no listeners): a slab of dark
   * glass with pale edges (entities/EntityLook).
   * @param {{x:number, y:number, z:number}} position - base world position
   */
  static buildClosedMesh(position) {
    const mesh = new THREE.Mesh(GATE_GEOMETRY, createGateMaterial());
    mesh.position.set(position.x, position.y + 1.5, position.z);
    return mesh;
  }

  createMesh() {
    this.mesh = Gate.buildClosedMesh(this.position);
  }

  _createNotationDisplay() {
    this.notationDisplay = new NotationDisplay({
      song: this.requiredSong,
      entityType: 'gate',
      timeSignature: this.timeSignature,
      keySignature: this.keySignature,
    });
    for (const noteMesh of this.notationDisplay.meshes) {
      this.mesh.add(noteMesh);
    }
  }

  /**
   * Callback for when a note is played (from ListeningManager)
   * @param {Object} noteEvent - { pitch, length, timestamp, source, sourcePosition }
   */
  onNoteCaptured(noteEvent) {
    // A sound carries as far as its source's audible range (fall back to our
    // own range for sources that don't declare one). Sound from another area
    // arrives via the doorway: sourcePosition is the door on OUR side and
    // extraDistance is the source->partner-gate leg (+ closed-door leak) —
    // this is how a song can be completed by singing on both sides of a door.
    // One door, two ears (ruled 2026-07-11): a SAME-AREA pair shares its
    // heard-note state — the note also counts from the partner face, with no
    // leak between the faces. (Cross-area pairs get the same treatment in
    // PortalManager's seam router.)
    // E17 (round 13): a chord gate ignores the note events entirely (it
    // judges what sounds each frame, _collectHeard; its storm colour too)
    if (this.mode === 'chord') return;
    const reached = this._reaches(noteEvent);
    // E23 (round 19): what it counted of each creature's LATEST note (a closed gate's frozen side)
    if (noteEvent.sourceEntity) this._heardLast.set(creatureKey(noteEvent.sourceEntity), reached);
    if (!reached) return; // Too far, ignore

    // A pause before this note ends any waking into a song: what it hears
    // now starts fresh. Every sound in range counts, heard or not.
    const msPerBeat = 60000 / worldTempo();
    const startMs = Number.isFinite(noteEvent.timestamp) ? noteEvent.timestamp : worldNow();
    if (startMs > this._lastSoundEndMs + PHRASE_GAP_BEATS * msPerBeat) {
      this._wakingIntoSong = false;
      this._quietUntilPause = false;
    }
    this._lastSoundEndMs = Math.max(
      this._lastSoundEndMs,
      startMs + soundingBeats(noteEvent) * msPerBeat
    );

    // Deaf during the wrong-note lockout: the note isn't captured at all, so
    // a correct song can't ride in behind wrong notes. See
    // MISMATCH_LOCKOUT_MS.
    if (worldNow() < this._lockoutUntilMs) return;

    // Capture the note (one the pole is reaching for sings for no gate: singerTaken)
    const taken = E25_ON && noteEvent.sourceEntity && noteEvent.sourceEntity.reachedFor;
    this.capturedNotes.push(taken ? { ...noteEvent, voided: true } : noteEvent);
  }

  /**
   * A completed take is consumed so its notes don't re-open the gate every
   * frame — the TAKE, and nothing heard after it: a take that starts as this
   * one ends (a creature singing back to back, its next downbeat landing on
   * this window's last frame) still counts. Its own notes go, so they can't
   * corrupt that next window either; history before them is forgotten
   * (core/phraseMatching's trim horizon), what follows them stays judgeable.
   * @param {?{lastNoteMs: number}} take - phraseMatching's `_completedTake`
   */
  _consumeTake(take) {
    const now = worldNow();
    const lastNoteMs = take && Number.isFinite(take.lastNoteMs) ? take.lastNoteMs : now;
    const tempo = worldTempo();
    const tolMs = TOL_BEATS * (60000 / tempo);
    this.capturedNotes = this.capturedNotes.filter((n) => n.timestamp > lastNoteMs);
    // An anchor after the take's last note is judgeable (it must lie past
    // the horizon by the tolerance), nothing at or before it
    this._trimHorizonMs = Math.max(this._trimHorizonMs ?? -Infinity, lastNoteMs - tolMs);
    this._lastJudgedStartBeat = undefined;
  }

  /** The other face of an in-level (same-puzzle) door pair, or null. */
  _sameAreaPartner() {
    if (!this.link || !this.area || this.link.puzzleId !== this.area.id) return null;
    return (
      this.area.entityManager
        .getByType('gate')
        .find((g) => g !== this && g.gateId === this.link.gateId) || null
    );
  }

  /**
   * Update gate state. A gate is OPEN WHILE ITS SONG LOOPS (ruled
   * 2026-11-25, replacing the latch): it opens when its song has been
   * performed TO COMPLETION and stays open while the performance goes on —
   * the next loop starting where the last ended (isHeldOpen) — and closes
   * when it stops: a loop that doesn't come on time, a wrong note, a singer
   * carried off or out of range all break it the same way. Never on someone
   * standing in it: it waits until they are clear. While closed, a correct
   * performance in progress FADES the shell toward transparency (wordless
   * "it hears you" — previewing the open state); a wrong note snaps it back
   * to solid with the red flash.
   */
  update(deltaTime) {
    // Lit by its own area's singing creatures (known once it is placed)
    if (this.area && this._litBy !== this.area && this.mesh) {
      this._litBy = this.area;
      bindAreaLight(this.mesh.material, this.area.light);
    }
    this._updateMismatchFlash();
    this._updateHushFlash(deltaTime);
    this._trackSides();
    this._e25Watch();
    if (E25_ON && !this.isOpen) this._reopenIfReturned();
    // E25: a SOLVED gate stays open (until a key is taken: keyTaken): it judges nothing it hears
    if (E25_ON && this.isOpen && !this.alwaysOpen) {
      this.capturedNotes = [];
      this._inProgress = false;
      this._fade = 0;
      return;
    }

    // Sliding window: forget notes older than the retention period. (A hard
    // periodic wipe used to split playbacks that straddled the boundary,
    // making slow-tempo solutions impossible.)
    const cutoff = worldNow() - Gate.CAPTURE_RETENTION_MS;
    if (this.capturedNotes.length > 0 && this.capturedNotes[0].timestamp < cutoff) {
      this.capturedNotes = this.capturedNotes.filter((n) => n.timestamp >= cutoff);
      // Everything before the cutoff is now unknowable — matching must not
      // mistake forgotten notes for silence (a trimmed take once left a
      // cycle-aligned remnant that "matched" with phantom leading silence)
      this._trimHorizonMs = cutoff;
    }

    // Segment everything heard into silence-delimited phrases and compare
    // against the target: `true` = the whole song landed, 'in-progress' = a
    // correct performance is underway, 'mismatch' = a wrong utterance ended.
    // (Re-judged only when the verdict could have changed.)
    if (this.mode === 'chord') {
      this._updateChord();
      this._checkQuietBlame();
      this._updateFade(deltaTime);
      if (this.isOpen && !this.alwaysOpen) {
        if (this.isHeldOpen()) this._lapseSeen = false;
        else if (!this._lapseSeen) this._lapseSeen = true;
        else if (!this._occupied()) this.close();
      }
      return;
    }
    // E16: a release re-armed this gate (AbsorbManager): one song span after
    // the voice's first note, if nothing correct is under way, it forgets
    // that it woke into a song, so its next wrong note flashes once
    if (
      this._rearmAtBeat !== undefined &&
      gameState.musicalClock &&
      gameState.musicalClock.getCurrentBeat() >= this._rearmAtBeat
    ) {
      this._rearmAtBeat = undefined;
      if (!this.isOpen && !this._inProgress) {
        // round 13: the re-arm wins over any quiet still running (a take's,
        // a build's): the player's latest act is this release
        this._wakingIntoSong = false;
        this._quietUntilPause = false;
        this._quietUntilBeat = undefined;
        this._quietClosesUntilBeat = undefined;
        this._lastJudgedStartBeat = undefined;
      }
    }
    this._endWake();
    const result = this.capturedNotes.length > 0 ? evaluatePhrasesCached(this) : false;

    this._inProgress = result === 'in-progress';
    if (result === true) {
      // The next loop is due where this one ended (after the song's leading
      // rest, if it has one)
      const take = this._completedTake;
      const msPerBeat = 60000 / worldTempo();
      const endMs = take && Number.isFinite(take.endMs) ? take.endMs : worldNow();
      const lead = SongMatcher.targetTimeline(this.requiredSong).onsets[0]?.beat || 0;
      // E23 (round 19): the voices of this whole take join its last whole state (reset at an opening)
      if (!this.isOpen) this._whole.clear();
      const lastMs = take && Number.isFinite(take.lastNoteMs) ? take.lastNoteMs : Infinity;
      for (const n of this.capturedNotes) {
        if (n.timestamp <= lastMs && n.sourceEntity) this._whole.add(creatureKey(n.sourceEntity));
      }
      this._consumeTake(take);
      this._wakingIntoSong = false;
      this._quietUntilPause = false;
      const singers =
        take && take.singers ? [...take.singers].filter((s) => s.type === 'creature') : [];
      if (!E25_ON || singers.every(Gate._stillThere)) {
        this._takeSingers = singers; // its keys, in its ear still or not (_e25Freeze)
        this.open(endMs + (lead + Gate.LOOP_LATE_BEATS) * msPerBeat);
        this._takeSingers = null;
      }
    } else if (result === 'mismatch' && (this._wakingIntoSong || this._inQuietWindow())) {
      // Woke into a song already under way: what it heard was the song's
      // middle, not a wrong note. Drop it quietly and wait for the song's
      // next start (a mismatch means no heard note could start it).
      // E18/E19 (round 12): within its QUIET WINDOW (a release by it while
      // it was open, a take from its ear, an area built or pruned that it
      // hears through) a mismatch is the world's change, not the player's
      // mistake at this gate: dropped the same way, and a loop it held
      // breaks QUIETLY (closes by its lapse, no flash, no lockout), and it
      // stays waking into the sound that goes on until a pause or opening.
      const quiet = this._inQuietWindow();
      const closes =
        quiet &&
        this._quietClosesUntilBeat !== undefined &&
        gameState.musicalClock.getCurrentBeat() <= this._quietClosesUntilBeat;
      this.capturedNotes = [];
      this._trimHorizonMs = worldNow();
      this._lastJudgedStartBeat = undefined;
      if (quiet) {
        // round 13: a quiet mismatch no longer cancels an E16 re-arm (only a
        // take from its ear after the release does: quietAfterTake)
        this._wakingIntoSong = true;
        this._quietUntilPause = true;
        // (a release or a take broke it: it closes now; a build or prune
        // only quiets it: a loop it still holds goes on until it lapses)
        if (closes && this.isOpen && this._holdUntilMs !== Infinity) {
          this._holdUntilMs = -Infinity;
          this._lapseSeen = true;
        }
      }
    } else if (result === 'mismatch') {
      // A wrong note snaps the gate back to solid (then the red flash lands)
      this._fade = 0;
      this._inProgressSinceMs = null;
      // ...and voids the attempt: everything heard is dropped and the gate
      // goes deaf for the lockout window (see MISMATCH_LOCKOUT_MS).
      this.capturedNotes = [];
      this._trimHorizonMs = worldNow();
      this._lastJudgedStartBeat = undefined;
      this._lockoutUntilMs = worldNow() + Gate.MISMATCH_LOCKOUT_MS;
      // ...and, if the sound goes on through the lockout, it wakes into it
      // (see _wakingIntoSong)
      this._wakingIntoSong = true;
      // ...and breaks the loop: a door its loop held closes (one opened by
      // fiat stays open until close())
      if (this._holdUntilMs !== Infinity) {
        this._holdUntilMs = -Infinity;
        this._lapseSeen = true;
        // E20: the close this causes keeps the lockout, the flash and the waking
        if (E20 && this.isOpen) this._closeKeepsLockout = true;
      }
      this._applyLook();
      this._flashMismatch();
    }

    this._checkQuietBlame();
    this._updateFade(deltaTime);

    // The loop stopped: closed — once nobody stands in the door (either
    // face). A door's faces decide together (isHeldOpen reads both), so
    // they close in the same frame (PortalManager mirrors it too).
    if (this.isOpen && !this.alwaysOpen) {
      if (this.isHeldOpen()) this._lapseSeen = false;
      else if (!this._lapseSeen) this._lapseSeen = true; // seen once: next update decides
      else if (!this._occupied()) this.close();
    }
  }

  /**
   * Is its song still looping — a correct performance under way, or the
   * next loop not yet due? A door's two faces are ONE door: either face's
   * loop holds both (a one-way pair, with an alwaysOpen face, is two
   * independent faces).
   */
  isHeldOpen() {
    if (this._loopGoesOn()) return true;
    const partner = this._partner();
    return Boolean(partner && partner._loopGoesOn());
  }

  /**
   * E19: the world changed what this gate can hear, and the player did not
   * change it (its area was built, or an area one of its area's doors leads
   * into was built or pruned). A timed gate wakes into whatever sounds (no
   * flash until a pause or an opening; a correct take still opens it); a
   * chord gate records what sounds on its next frame instead of flashing it.
   */
  wakeIntoSong(settleBeat = -Infinity) {
    if (this.alwaysOpen) return;
    if (this.mode === 'chord') {
      this._chordJudged = false;
      return;
    }
    const msPerBeat = 60000 / worldTempo();
    const beat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    this.quietUntil(beat + this._songBeats + 0.5);
    this._wakingIntoSong = true;
    this._quietUntilPause = true;
    // as if a sound in its ear went on until every creature it can hear has
    // started a song of its own (PortalManager._settleBeat; at least a beat
    // from now): no pause before then ends the waking, so what it hears
    // until the loop is whole again is the middle of a song, not a fresh
    // start (round 14: a fixed 4 beats let a rebuilt canon flash, its
    // cello's next song 5.8 beats away)
    const ahead = Math.max(1, settleBeat - beat);
    this._lastSoundEndMs = Math.max(
      this._lastSoundEndMs || -Infinity,
      worldNow() + ahead * msPerBeat
    );
    // E19 (round 18): what it woke among, and when the wake ends (_endWake). A second wake before the
    // first ends keeps the first's sources (what was there before ANY change) and the later end
    if (this._wakeEndBeat === undefined) {
      this._flashedSinceWake = false;
      this._wakeSourcesPending = true;
      this._wakeAreas =
        gameState.world && gameState.world._areas ? new Set(gameState.world._areas.values()) : null;
    }
    this._wakeFromMs = worldNow() + Math.max(0, settleBeat - beat) * msPerBeat;
    this._wakeEndBeat = Math.max(
      this._wakeEndBeat ?? -Infinity,
      Math.max(settleBeat, beat) + this._songBeats + 0.5
    );
  }

  /**
   * E18 for takes: the player took a voice from this timed gate's ear. Its
   * pending E16 re-arm is cancelled and it wakes into the sound that goes
   * on (quiet until a pause or an opening): a take never makes a gate
   * flash. Open, it closes by its lapse, quietly.
   */
  quietAfterTake() {
    if (this.alwaysOpen || this.mode === 'chord') return;
    this.cancelWakeCheck();
    this._rearmAtBeat = undefined;
    const msPerBeat = 60000 / worldTempo();
    const beat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    this.quietUntil(beat + this._songBeats + 0.5, true);
    this._wakingIntoSong = true;
    this._quietUntilPause = true;
    this._lastSoundEndMs = Math.max(this._lastSoundEndMs || -Infinity, worldNow() + msPerBeat);
  }

  /**
   * E19 (round 18): the player's own take or release in this gate's ear settles its pending wake check:
   * from then on E16/E18 govern what it may flash (a take is never answered by the wake's end).
   */
  cancelWakeCheck() {
    this._wakeEndBeat = undefined;
    this._wakeSources = null;
    this._wakeAreas = null;
    this._wakeSourcesPending = false;
  }

  /** E18/E19: is the world clock inside this gate's quiet window? */
  _inQuietWindow() {
    if (this._quietUntilBeat === undefined || !gameState.musicalClock) return false;
    if (gameState.musicalClock.getCurrentBeat() <= this._quietUntilBeat) return true;
    // round 15: the closing part never outlives the window
    this._quietUntilBeat = undefined;
    this._quietClosesUntilBeat = undefined;
    return false;
  }

  /**
   * E18/E19: open a quiet window until `untilBeat` (kept if one runs longer).
   * @param {number} untilBeat
   */
  quietUntil(untilBeat, closes = false) {
    if (this._quietUntilBeat === undefined || this._quietUntilBeat < untilBeat) {
      this._quietUntilBeat = untilBeat;
    }
    if (closes)
      this._quietClosesUntilBeat = Math.max(this._quietClosesUntilBeat ?? -Infinity, untilBeat);
  }

  /** This face's own loop: under way, or the next one not yet due. */
  _loopGoesOn() {
    if (this.mode === 'chord') return this._chordHeld || this._holdUntilMs === Infinity;
    return this._inProgress || worldNow() <= this._holdUntilMs;
  }

  /** E17: the door's other face for HEARING (one-way pairs too), or null. */
  _earPartner() {
    if (!this.link) return null;
    return (
      this._sameAreaPartner() ||
      (gameState.world && gameState.world.partnerOf ? gameState.world.partnerOf(this) : null)
    );
  }

  /**
   * E17: the pitches sounding in this chord gate's ear NOW (MIDI set): every
   * sounding source within ITS OWN range of this face or of the partner
   * face (each face hears its own area; through other doors by the doorway
   * model, seamSourcesFor). Duplicates are one pitch.
   */
  _collectHeard(out, wrongSrc = null, inEar = null) {
    out.clear();
    if (wrongSrc) wrongSrc.clear();
    if (inEar) inEar.clear();
    const faces = [this];
    const partner = this._earPartner();
    if (partner && partner.area) faces.push(partner);
    for (const face of faces) {
      const { area } = face;
      if (!area) continue;
      for (const e of area.entities) {
        const sounding = isSounding(e) && e.currentNote;
        if (e.ambient) continue; // E14 (round 25): no gate hears an ambient voice
        if (!sounding && !(inEar && e.type === 'creature' && !e.silenced)) continue;
        const range = Math.min(rangeOf(e, this.audibleRange), face.earRange);
        // same-area partner face: distance from either face
        let d = getDistance(face.position, e.position);
        const sap = face._sameAreaPartner();
        if (sap) d = Math.min(d, getDistance(sap.position, e.position));
        if (!Gate._faceHears(face, e, d, range)) continue;
        if (inEar) inEar.add(e);
        if (!sounding) continue;
        const m = midiOf(e.currentNote.pitch);
        out.add(m);
        if (wrongSrc && this._chordSet && !this._chordSet.has(m)) wrongSrc.set(e, m);
      }
      if (gameState.world && gameState.world.seamSourcesFor) {
        for (const src of gameState.world.seamSourcesFor(area)) {
          // E22 (round 18): a door hears the area across it ONLY through its own pair, by the far
          // face's own rule (shared ears): a source of the partner's area, whether it comes through
          // this pair (counted from the partner face) or through another door of this area (the
          // island and BACK join the same two areas), is skipped here
          if (
            partner &&
            partner.area !== face.area &&
            (src.doorPosition === face.position ||
              (src.entity && src.entity.area === (face === this ? partner.area : this.area)))
          )
            continue;
          const d = src.extraDistance + getDistance(face.position, src.doorPosition);
          // E23 (round 19): a source through another door of this area is on the side its sound enters by
          if (
            face._counts(
              src.entity,
              face._sideAtPos(src.doorPosition),
              d <= Math.min(src.range ?? this.audibleRange, face.earRange)
            )
          ) {
            const m = midiOf(src.note.pitch);
            out.add(m);
            const key = src.entity || src.note;
            if (inEar) inEar.add(key);
            if (wrongSrc && this._chordSet && !this._chordSet.has(m)) wrongSrc.set(key, m);
          }
        }
      }
    }
    return out;
  }

  /** E17: judge the chord now. */
  _updateChord() {
    const clock = gameState.musicalClock;
    const beat = clock ? clock.getCurrentBeat() : worldNow() / 500;
    const heard = this._collectHeard(this._heardNow, this._wrongSrcNow, this._inEarNow);
    let wrong = false;
    let flash = false;
    for (const m of heard) {
      if (this._chordSet.has(m)) continue;
      wrong = true;
      this._wrongLastHeard.set(m, beat);
    }
    for (const src of this._wrongSrcNow.keys()) {
      const last = this._srcLastInEar.get(src);
      if (this._chordJudged && (last === undefined || beat - last > CHORD_REFLASH_BEATS))
        flash = true;
    }
    for (const src of this._inEarNow) this._srcLastInEar.set(src, beat);
    if (this._srcLastInEar.size > 64) {
      for (const [src, last] of this._srcLastInEar)
        if (beat - last > 8) this._srcLastInEar.delete(src);
    }
    this._chordJudged = true;
    let complete = !wrong;
    if (complete)
      for (const m of this._chordSet)
        if (!heard.has(m)) {
          complete = false;
          break;
        }
    if (complete) {
      if (this._chordSinceBeat === null) this._chordSinceBeat = beat;
      if (beat - this._chordSinceBeat >= CHORD_SETTLE_BEATS) this._chordHeld = true;
    } else {
      this._chordSinceBeat = null;
      this._chordHeld = false;
    }
    this._inProgress = complete && !this._chordHeld && !this.isOpen;
    if (this._chordHeld) {
      // E23 (round 19): its last whole state: every creature in its ear while the chord holds
      if (!this.isOpen) this._whole.clear();
      for (const src of this._inEarNow)
        if (src && src.type === 'creature') this._whole.add(creatureKey(src));
    }
    if (this._chordHeld && !this.isOpen && !this._poleTaking()) this.open(-Infinity);
    // E18 for chord gates: only a CLOSED gate flashes
    if (flash && !this.isOpen) {
      // round 15: snapped solid as a timed gate's wrong note (_applyLook
      // paints the closed shell; _fade = 0 alone repaints nothing)
      this._fade = 0;
      this._inProgressSinceMs = null;
      this._applyLook();
      this._flashMismatch();
    }
  }

  /** The door's other face, if it shares this one's openness (not a one-way pair). */
  _partner() {
    if (!this.link) return null;
    const partner =
      this._sameAreaPartner() ||
      (gameState.world && gameState.world.partnerOf ? gameState.world.partnerOf(this) : null);
    if (!partner || partner.alwaysOpen || this.alwaysOpen) return null;
    return partner;
  }

  /** Is the player standing in this door (either face)? */
  _occupied() {
    if (this._playerInside()) return true;
    const partner = this._partner();
    return Boolean(partner && partner._playerInside());
  }

  /**
   * Is a sound within its range of this gate (or of a same-area partner
   * face: one door, two ears)? The rule every heard note goes by.
   */
  _reaches(noteEvent) {
    let distance =
      (noteEvent.extraDistance || 0) + getDistance(this.position, noteEvent.sourcePosition);
    const partner = this._sameAreaPartner();
    if (partner) {
      distance = Math.min(
        distance,
        (noteEvent.extraDistance || 0) + getDistance(partner.position, noteEvent.sourcePosition)
      );
    }
    const live = distance <= Math.min(noteEvent.sourceRange ?? this.audibleRange, this.earRange);
    // E23 (round 19): counted by the side the creature is on (its own area), by the door's other
    // face's rule (a source of the partner's area, through the pair: shared ears), or by the side its
    // sound enters this area by (through another door)
    const e = noteEvent.sourceEntity;
    if (!e || !this._engaged) return live;
    if (e.area === this.area && !noteEvent.extraDistance)
      return this._counts(e, this._sideOfEntity(e), live);
    const far = this._earPartner();
    if (far && far.area && e.area === far.area && far.area !== this.area)
      return far._counts(e, far._sideOfEntity(e), live);
    return this._counts(e, this._sideAtPos(noteEvent.sourcePosition), live);
  }

  /**
   * E18 (round 18) / E19 (round 18): the creatures in this gate's ear now (within each one's range,
   * and E22's earRange, of this face, of a same-area partner, or of the door's other face in
   * another area by that face's own rule; through the area's other doors by the doorway model),
   * sounding or between notes, not in the pole. Into `out` (a Set).
   */
  _sourcesInEar(out = new Set(), seams = true) {
    out.clear();
    const faces = [this];
    const partner = this._earPartner();
    if (partner && partner.area && partner.area !== this.area) faces.push(partner);
    for (const face of faces) {
      const { area } = face;
      if (!area) continue;
      const sap = face._sameAreaPartner();
      for (const e of area.entities) {
        // (a creature just let out is `held` but not `silenced` until the pole is back: it counts)
        if (e.type !== 'creature' || e.silenced || e.ambient) continue; // E14: no gate hears an ambient voice
        let d = getDistance(face.position, e.position);
        if (sap) d = Math.min(d, getDistance(sap.position, e.position));
        if (Gate._faceHears(face, e, d, Math.min(rangeOf(e, this.audibleRange), face.earRange)))
          out.add(e);
      }
      if (seams && gameState.world && gameState.world.seamSourcesFor) {
        for (const src of gameState.world.seamSourcesFor(area)) {
          if (
            partner &&
            partner.area !== face.area &&
            (src.doorPosition === face.position ||
              (src.entity && src.entity.area === (face === this ? partner.area : this.area)))
          )
            continue;
          const d = src.extraDistance + getDistance(face.position, src.doorPosition);
          if (
            face._counts(
              src.entity,
              face._sideAtPos(src.doorPosition),
              d <= Math.min(src.range ?? this.audibleRange, face.earRange)
            )
          )
            out.add(src.entity || src.note);
        }
      }
    }
    return out;
  }

  /** E25 (round 20): this gate's identity in a creature's frozen set (the door's: either face) */
  e25Key() {
    // round 22 (fault 10.2): the door's CANONICAL id from the level data (both faces' puzzle and
    // gate ids, sorted), never from what is loaded: a face built while its partner's area is not
    // loaded used to key itself alone, so the keys it froze no longer matched after a rebuild
    const a = this.area ? this.area.id : '?';
    const mine = `${a}:${this.gateId || this.id}`;
    if (!this.link || !this.link.puzzleId || !this.link.gateId) return mine;
    const theirs = `${this.link.puzzleId}:${this.link.gateId}`;
    return mine < theirs ? mine : theirs;
  }

  /** E25 (round 20): would this face (or its same-area partner) hear own-area creature `e` at `pos`? */
  e25HearsAt(e, pos) {
    let d = getDistance(this.position, pos);
    const sap = this._sameAreaPartner();
    if (sap) d = Math.min(d, getDistance(sap.position, pos));
    return d <= Math.min(rangeOf(e, this.audibleRange), this.earRange);
  }

  /**
   * E25: the gate opened, and these are its KEYS: every creature in its ear now (either face, or
   * through another door: round 28), needed or not. Each is frozen until the player takes it
   * (round 28), and taking any one of them closes the gate (Gate.keyTaken).
   */
  _e25Freeze() {
    if (!E25_ON || this.alwaysOpen) return;
    const key = this.e25Key();
    // its keys put back: those join the ones that never left; else a new set
    if (!this._keysReturned) this._e25Thaw();
    // (round 28, blind test 19: and every singer of the take that opened it, one pushed out of its
    // ear before the song ended too; never one the pole is already reaching for)
    const inEar =
      this._keysReturned || new Set([...this._sourcesInEar(), ...(this._takeSingers || [])]);
    for (const e of inEar) {
      if (!e || e.type !== 'creature' || e.reachedFor) continue;
      if (!e._frozenBy) e._frozenBy = new Set();
      e._frozenBy.add(key);
    }
  }

  /** Every loaded area (the active one alone where there is no world) */
  static _loadedAreas() {
    const areas =
      gameState.world && gameState.world._areas ? [...gameState.world._areas.values()] : [];
    return areas.length || !gameState.activeArea ? areas : [gameState.activeArea];
  }

  /** E25 (round 28): it opens anew: the creatures of its last opening are its keys no longer */
  _e25Thaw() {
    const key = this.e25Key();
    for (const area of Gate._loadedAreas()) {
      for (const e of area.entities) {
        if (e.type === 'creature' && e._frozenBy) e._frozenBy.delete(key);
      }
    }
  }

  /**
   * E25 (round 28, Caleb 2026-12-24): the player takes `creature`: every gate it opened CLOSES, both
   * faces of a door. Called at the PRESS of R (AbsorbManager), before the player can take another
   * step, so nobody walks a key through its own gate while the pole is still reaching.
   * PUT BACK WHAT YOU TOOK and it opens again (_reopenIfReturned), whatever else sings there and
   * whenever it is let out: so no take is ever final (a wrong voice left on the far side would else
   * jam a gate nobody can reach any more). It also opens on its song, like any closed gate.
   * @param {Creature} creature
   */
  static keyTaken(creature) {
    const keys = creature._frozenBy;
    if (!E25_ON || !keys || keys.size === 0) return;
    const loaded = new Set();
    const away = new Set(keys); // faces not loaded: closed when they are built again
    for (const area of Gate._loadedAreas()) {
      for (const gate of area.entities) {
        if (gate.type !== 'gate' || gate.alwaysOpen || !keys.has(gate.e25Key())) continue;
        loaded.add(`${area.id}:${gate.gateId || gate.id}`);
        if (gate.link) away.add(`${gate.link.puzzleId}:${gate.link.gateId}`);
        gate._closeForTake(creature);
      }
    }
    for (const face of away) if (!loaded.has(face)) WorldMemory.closeGate(face, songKey(creature));
    keys.clear();
  }

  /**
   * E25 (round 28, blind test 19): the pole takes `creature` (called at the PRESS of R): what it sang
   * opens no gate any more. A closed TIMED gate judges notes it has already heard, at their written
   * length: R late in the song would else put the key in the pole, the gate open on its notes, and
   * the player walk it through. Its notes stay where they are, VOIDED: a take that needs one of them
   * fails (core/phraseMatching), quietly; the others' notes and next loop count as ever, and a wrong
   * voice's notes still jam the takes they fell in (taking a jammer opens nothing after the fact).
   * @param {Creature} creature
   */
  static singerTaken(creature) {
    if (!E25_ON) return;
    for (const area of Gate._loadedAreas()) {
      for (const gate of area.entities) {
        if (gate.type !== 'gate' || gate.mode === 'chord' || gate.alwaysOpen || gate.isOpen)
          continue;
        const sang = gate.capturedNotes.some((n) => n.sourceEntity === creature);
        if (!sang && !gate._hearsCreature(creature)) continue;
        // (a new array: phraseMatching's verdict is cached by it)
        if (sang)
          gate.capturedNotes = gate.capturedNotes.map((n) =>
            n.sourceEntity === creature ? { ...n, voided: true } : n
          );
        gate.quietAfterTake();
      }
    }
  }

  /** Is a take's singer still in the world: its area loaded, not in the pole nor reached for? */
  static _stillThere(creature) {
    return (
      !creature.silenced &&
      !creature.reachedFor &&
      Gate._loadedAreas().some((area) => area.entities.includes(creature))
    );
  }

  /** E25 (round 28): closed by the take of a key: quietly (a take flashes nothing red), its edges
   * lit once in the colour of the voice that left */
  _closeForTake(creature) {
    this._missing.push(songKey(creature));
    if (!this.isOpen) return; // another of its keys was taken before this one
    if (this.mode === 'chord') this._chordJudged = false;
    else this.quietAfterTake();
    this.close();
    if (creature.ownHarmony) this.flashHush(creature.ownHarmony().main);
  }

  /** Shut because the player took a key of it, and not opened since (CollisionDetector.shutGateBlocks) */
  get shutByTake() {
    return !this.isOpen && this._missing.length > 0;
  }

  /** E25 (round 28): every key taken from it is back in its ear (the same song will do, whoever
   * sings it): it opens again, and those are its keys */
  _reopenIfReturned() {
    if (this._missing.length === 0) return;
    const key = this.e25Key();
    const back = [];
    const inEar = [...this._sourcesInEar()].filter(
      (e) =>
        e.type === 'creature' &&
        !e.held &&
        !e.hushed &&
        !e.reachedFor &&
        !(e._frozenBy && e._frozenBy.has(key))
    );
    for (const song of this._missing) {
      const e = inEar.find((c) => !back.includes(c) && songKey(c) === song);
      if (!e) return;
      back.push(e);
    }
    this._keysReturned = back;
    this.open();
    this._keysReturned = null;
  }

  /** Is the pole already on its way to a creature in this gate's ear? It is as good as gone: it
   * opens nothing (round 28: else a gate could open on it in the moment before the tip connects) */
  _poleTaking() {
    if (!E25_ON) return false;
    for (const e of this._sourcesInEar()) if (e.reachedFor) return true;
    return false;
  }

  /**
   * E25 (round 20; round 23 restated): an open gate's ear admits nothing new. HUSH ONLY ON ENTRY:
   * a creature is hushed by this watch iff it is in this gate's ear now, was NOT at this gate's
   * previous watch, is not in the pole, is not this gate's key, and was already in the world AT that
   * previous watch (its `_e25PlacedBeat`, stamped when it is built, rebuilt or woken out of the pole,
   * is before the beat of this gate's previous watch, `_e25LastWatchBeat`). "No gate has seen it
   * before", read gate by gate, is NOT the rule: it hushed a creature let out where two open gates hear it (the second gate, same frame).
   * Creature catches drifts and pushes as they happen; this catches anything else.
   * Knobs (comparisons only): E25SEEN=literal (round 22 text read gate by gate), =r22 (round 22's
   * code); E25HELD=out (the watch ignores creatures still in the pole, as blind test 13's build did).
   */
  _e25Watch() {
    if (!E25_ON || this.alwaysOpen) return;
    const now = this._e25Now || (this._e25Now = new Set());
    const prev = this._e25Prev || (this._e25Prev = new Set());
    if (!this.isOpen) {
      prev.clear();
      this._e25LastWatchBeat = -Infinity;
      return;
    }
    this._sourcesInEar(now, false);
    if (E25_HELD_OUT) for (const e of [...now]) if (e && e.held) now.delete(e);
    const key = this.e25Key();
    const beatNow = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    // round 22 (fault 10.2): a face's FIRST watch after it was built (a fresh area, or one rebuilt
    // from WorldMemory) only learns what is already in its ear: those were there before it
    if (!this._e25Primed) {
      this._e25Primed = true;
      prev.clear();
      for (const e of now) if (e && !e.hushed) prev.add(e);
      for (const e of now) if (e) e._e25Seen = true;
      this._e25LastWatchBeat = beatNow;
      return;
    }
    for (const e of now) {
      if (!e || e.type !== 'creature' || e.hushed) continue;
      // round 25: a face hushes only creatures of its OWN area (the door's other face watches its own)
      if (!E25_R24 && e.area !== this.area) continue;
      if (e._frozenBy && e._frozenBy.has(key)) continue;
      if (prev.has(e) || e.held) continue;
      if (E25_SEEN === 'literal' || E25_SEEN === 'r22') {
        if (!e._e25Seen) continue;
      } else if (!(e._e25PlacedBeat < this._e25LastWatchBeat)) continue;
      e.hush(this);
    }
    this._e25LastWatchBeat = beatNow;
    prev.clear();
    for (const e of now) if (e && !e.hushed) prev.add(e);
    // the literal reading marks "seen" as each gate looks, so a later gate the same frame hushes
    for (const e of now) if (e) e._e25Seen = true;
  }

  /** E23 (round 19): does face `face` count own-area entity `e` at distance `d` within `range`? */
  static _faceHears(face, e, d, range) {
    return face._counts(e, face._sideOfEntity(e), d <= range);
  }

  /** E23 (round 19): this gate's side map (core/gateSides), or null (an older level: the rule is off) */
  _sideMap() {
    if (this._sides === undefined) {
      this._sides = this.area && this.area.sideMaps ? this.area.sideMaps.forGate(this) : null;
    }
    return this._sides;
  }

  /** E23 (round 19): the side of this gate a creature of its own area is on (its last known one if
   * it stands where there is no floor node) */
  _sideOfEntity(e) {
    const map = this._sideMap();
    if (!map || !e || !e.position) return null;
    let side = map.sideAt(e.position, e.elevation ?? Math.round(e.position.y / ELEVATION_HEIGHT));
    if (side === null) side = this._lastSide.get(e) ?? null;
    else this._lastSide.set(e, side);
    return side;
  }

  /** E23 (round 19): the side of this gate a world position of its area is on */
  _sideAtPos(pos) {
    const map = this._sideMap();
    if (!map || !pos) return null;
    return map.sideAt(pos, Math.round((pos.y || 0) / ELEVATION_HEIGHT));
  }

  /**
   * E23 (round 19): is creature `e` (on side `side` of this face) counted? `live` = today's rule (in
   * range). Not engaged, an unknown side, or the side the player stands on: live. A frozen side:
   * only the creatures it counted when the player left that side, wherever they are now.
   */
  _counts(e, side, live) {
    if (!E23_ON || !this._engaged || !e || side === null || side === undefined) return live;
    if (side === this._pside) return live;
    const fz = this._frozen.get(side);
    if (!fz) return live;
    return fz.has(creatureKey(e));
  }

  /** E23 (round 19): what a side freezes with: its last whole state if open, else what it counts now */
  _freezeSet() {
    if (this.isOpen) return new Set(this._whole);
    const out = new Set();
    if (this.mode === 'chord') {
      if (this._inEarNow)
        for (const src of this._inEarNow)
          if (src && src.type === 'creature') out.add(creatureKey(src));
    } else {
      for (const [k, v] of this._heardLast) if (v) out.add(k);
    }
    return out;
  }

  /** E23 (round 19): freeze every side but the one the player stands on (each as of now) */
  _freezeOthers() {
    const map = this._sideMap();
    if (!map) return;
    for (const c of map.sides()) {
      if (c !== this._pside && !this._frozen.has(c)) this._frozen.set(c, this._freezeSet());
    }
  }

  /** E23 (round 19): the player is in this door's box for the first time: both faces engage */
  _engage() {
    const faces = [this];
    const far = this._earPartner();
    if (far && far !== this) faces.push(far);
    for (const f of faces) {
      if (f._engaged || f.alwaysOpen) continue; // eslint-disable-line no-continue
      f._engaged = true;
      f._freezeOthers();
    }
  }

  /**
   * E23 (round 19): a gate never changes behind the player. Every frame, every gate of every loaded
   * area: the side of it the player stands on (none while they are in its box, either face, or in
   * another area). The first time they stand in its box it ENGAGES: every side but theirs freezes.
   * When their side changes, every side they are not on is frozen (as of that moment, if not yet),
   * and the side they come to thaws: it is live again, and a voice that came into the ear there
   * while they were away is judged at once (_thawJudge).
   */
  _trackSides() {
    if (!E23_ON || this.alwaysOpen || !this.area || !gameState.player) return;
    const map = this._sideMap();
    if (!map) return;
    const inBox = this._occupied();
    if (inBox && !this._engaged) this._engage();
    let pside = null;
    if (!inBox && gameState.activeArea === this.area) {
      pside = map.sideAt(gameState.player.position, gameState.player.elevation);
      if (pside === null) pside = this._pside ?? null;
    }
    if (pside === this._pside) return;
    this._pside = pside;
    if (!this._engaged) return;
    this._freezeOthers();
    if (pside !== null && this._frozen.has(pside)) {
      const old = this._frozen.get(pside);
      this._frozen.delete(pside);
      this._thawJudge(pside, old);
    }
  }

  /** E23 (round 19): the pitches a creature sings (its song; a drone's pitch) */
  static _creatureMidis(e) {
    const out = songMidis(e.song || []);
    if (e.dronePitch) {
      const m = pitchMidi(e.dronePitch);
      if (m !== null && m !== undefined) out.add(m);
    }
    return out;
  }

  /**
   * E23 (round 19): the player is back on side `side`. Every creature there now in this face's ear
   * that it did not count while frozen (`old`) is judged as if just let out there (E18): an OPEN timed
   * gate is broken by any of them (R16), an open chord gate by a pitch outside its chord: it flashes
   * once and closes (E20: one flash, one lockout; each face of a door); a CLOSED gate flashes once
   * for one that sings a pitch its song does not name. Anything else is judged as it sounds.
   */
  _thawJudge(side, old) {
    const added = [];
    const sap = this._sameAreaPartner();
    for (const e of this.area.entities) {
      if (e.type !== 'creature' || e.silenced || e.ambient) continue; // eslint-disable-line no-continue
      if (old.has(creatureKey(e)) || this._sideOfEntity(e) !== side) continue; // eslint-disable-line no-continue
      let d = getDistance(this.position, e.position);
      if (sap) d = Math.min(d, getDistance(sap.position, e.position));
      if (d <= Math.min(rangeOf(e, this.audibleRange), this.earRange)) added.push(e);
    }
    if (added.length === 0) return;
    const names =
      this.mode === 'chord'
        ? this._chordSet
        : this._songMidis || (this._songMidis = songMidis(this.requiredSong));
    const wrong = added.filter((e) => [...Gate._creatureMidis(e)].some((m) => !names.has(m)));
    const breaks =
      this.isOpen &&
      this._holdUntilMs !== Infinity &&
      (this.mode === 'chord' ? wrong.length > 0 : true);
    if (!breaks && (this.isOpen || wrong.length === 0)) return;
    this.thawLog = (this.thawLog || 0) + 1;
    const far = this._earPartner();
    const faces =
      far && far.area && far.area !== this.area && !far.alwaysOpen ? [this, far] : [this];
    const beat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    for (const f of faces) {
      f.cancelWakeCheck();
      f._fade = 0;
      f._inProgressSinceMs = null;
      if (f.mode === 'chord') {
        if (f._srcLastInEar) added.forEach((e) => f._srcLastInEar.set(e, beat));
      } else {
        f.capturedNotes = [];
        f._trimHorizonMs = worldNow();
        f._lastJudgedStartBeat = undefined;
        f._lockoutUntilMs = worldNow() + Gate.MISMATCH_LOCKOUT_MS;
        f._wakingIntoSong = true;
      }
      if (breaks && f.isOpen) {
        f._closeKeepsLockout = true;
        f._flashMismatch();
        if (f._occupied()) {
          f._holdUntilMs = -Infinity;
          f._lapseSeen = true;
        } else f.close();
      } else {
        f._applyLook();
        f._flashMismatch();
      }
    }
  }

  /** Is creature `c` in this gate's ear (the rule of _sourcesInEar)? */
  _hearsCreature(c) {
    if (!c || c.silenced) return false;
    if (!this._earScratch) this._earScratch = new Set();
    return this._sourcesInEar(this._earScratch).has(c);
  }

  /**
   * E18 (round 18): a gate a release closed QUIETLY (because the voice newly completed another
   * gate) stays answerable for that voice: once the voice is in none of the gates it completed and
   * none of them is open, while it is still in this gate's ear, this gate flashes once (with E20's
   * lockout and waking). The voice taken, or out of this gate's ear, ends it. (Blind test 11: the F5
   * that completed N1 by its pitches, then slid to the dais's east face and jammed the hall door.)
   */
  _checkQuietBlame() {
    const b = this._quietBlame;
    if (!b) return;
    const c = b.creature;
    if (this.isOpen || !this._hearsCreature(c)) {
      this._quietBlame = null;
      return;
    }
    if (b.completed.some((g) => g.isOpen || g._hearsCreature(c))) return;
    this._quietBlame = null;
    this._fade = 0;
    this._inProgressSinceMs = null;
    if (this.mode === 'chord') {
      if (this._srcLastInEar && gameState.musicalClock)
        this._srcLastInEar.set(c, gameState.musicalClock.getCurrentBeat());
    } else {
      this.capturedNotes = [];
      this._trimHorizonMs = worldNow();
      this._lastJudgedStartBeat = undefined;
      this._lockoutUntilMs = worldNow() + Gate.MISMATCH_LOCKOUT_MS;
      this._wakingIntoSong = true;
    }
    this._applyLook();
    this._flashMismatch();
  }

  /**
   * E19 (round 18): a wake hides only what was already in the gate's ear when it woke. At its end
   * (the settle beat plus the gate's own span, `_wakeEndBeat`), if the creatures in its ear are not
   * the ones it woke among (one came in or left: the player's act, or drift), the waking ends: notes
   * heard before the settle beat are forgotten (a closed gate) and it judges from then on, so a
   * lasting wrong state that arose during the wake flashes once. Unchanged, it stays as E19 left it
   * (quiet until a pause).
   */
  _endWake() {
    if (this._wakeEndBeat === undefined || !gameState.musicalClock) return;
    const loaded =
      gameState.world && gameState.world._areas ? new Set(gameState.world._areas.values()) : null;
    // the creatures of the face areas loaded throughout the wake (a build or a prune is not a change
    // in the ear: an area pruned or rebuilt meanwhile is left out of the comparison)
    const kept = (set) => {
      const out = new Set();
      for (const e of set)
        if (
          e.area &&
          (!loaded || loaded.has(e.area)) &&
          (!this._wakeAreas || this._wakeAreas.has(e.area))
        )
          out.add(e);
      return out;
    };
    if (this._wakeSourcesPending) {
      // taken on the first frame after the wake (the doors are rebuilt by then)
      this._wakeSourcesPending = false;
      this._wakeSources = kept(this._sourcesInEar(new Set(), false));
    }
    if (gameState.musicalClock.getCurrentBeat() < this._wakeEndBeat) return;
    this._wakeEndBeat = undefined;
    // a flash since the wake began (a wrong release, E18; a wrong note) already told the player
    if (this._flashedSinceWake) {
      this._wakeSources = null;
      this._wakeAreas = null;
      return;
    }
    const now = kept(this._sourcesInEar(new Set(), false));
    // round 25 (blind test 15): BOTH sets filtered again now, by what is loaded now (E19's one
    // reading); E19FILTER=capture keeps the start set as filtered when it was captured
    const before = E19_FILTER_CAPTURE
      ? new Set(this._wakeSources || [])
      : kept(this._wakeSources || new Set());
    this._wakeSources = null;
    this._wakeAreas = null;
    let same = now.size === before.size;
    if (same)
      for (const e of now)
        if (!before.has(e)) {
          same = false;
          break;
        }
    if (same) return;
    this._wakingIntoSong = false;
    this._quietUntilPause = false;
    this._quietUntilBeat = undefined;
    this._quietClosesUntilBeat = undefined;
    if (!this.isOpen) {
      const from = this._wakeFromMs ?? worldNow();
      this.capturedNotes = this.capturedNotes.filter((n) => n.timestamp >= from);
      this._trimHorizonMs = Math.max(this._trimHorizonMs ?? -Infinity, from);
      this._lastJudgedStartBeat = undefined;
    }
  }

  /**
   * How far a correct performance has come toward opening this gate, 0..1
   * (the shell's fade): 0 while nothing correct is under way, or once open.
   * The storm answers it (entities/EnvironmentLook).
   */
  get solveProgress() {
    return this.isOpen || !this._inProgress ? 0 : this._fade;
  }

  /**
   * The notes this gate hears sounding NOW (its own ear: what it captured,
   * by the source's range and through doors, still within its notated
   * length), as MIDI numbers pushed onto `out` — the harmony whose colour
   * the storm shows while the gate is being solved. Visual only.
   * @param {number[]} out
   * @returns {number[]} out
   */
  soundingHeardInto(out) {
    // E17 (round 13): a chord gate's storm colour is the chord it hears now
    if (this.mode === 'chord') {
      for (const m of this._heardNow) out.push(m);
      return out;
    }
    const now = worldNow();
    const msPerBeat = 60000 / worldTempo();
    const notes = this.capturedNotes;
    // Newest last: walk back until notes are too old to still sound
    for (let i = notes.length - 1; i >= 0; i -= 1) {
      const note = notes[i];
      const age = now - note.timestamp;
      if (age > Gate.LONGEST_NOTE_MS) break;
      if (age >= 0 && age < soundingBeats(note) * msPerBeat) {
        const midi = midiOf(note.pitch);
        if (Number.isFinite(midi)) out.push(midi);
      }
    }
    return out;
  }

  /**
   * While the gate is CLOSED and a correct performance is underway, the
   * shell fades from opaque to FULLY transparent in step with the song's
   * progress (opacity = fraction of the song still to come) — previewing
   * the open state being earned. Anything else eases it back to solid.
   * Wordless mid-performance feedback (the door "hears you").
   */
  _updateFade(deltaTime) {
    if (!this.mesh || !this.mesh.material) return;
    if (!this.isOpen && this._inProgress) {
      const tempo = worldTempo();
      const songMs = this._songBeats * (60000 / tempo);
      // Resume from the CURRENT fade level rather than restarting at opaque:
      // if judgment ever drops in-progress for a frame mid-take (onset
      // boundaries, scheduling jitter), the shell must not snap solid and
      // re-fade — that reads as negative feedback during a correct take.
      if (!this._inProgressSinceMs) this._inProgressSinceMs = worldNow() - this._fade * songMs;
      const progress =
        songMs > 0 ? Math.min(1, (worldNow() - this._inProgressSinceMs) / songMs) : 1;
      if (progress !== this._fade) {
        this._fade = progress;
        this._paintShell(true, 1 - this._fade); // the edges charge with it
      }
      return;
    }
    this._inProgressSinceMs = null;
    if (!this.isOpen && this._fade > 0) {
      this._fade = Math.max(0, this._fade - Gate.FADE_RECOVER_RATE_PER_S * (deltaTime || 0.016));
      this._paintShell(this._fade > 0, 1 - this._fade);
    }
  }

  /**
   * Set the shell's transparency (and the charge its edges show: the fade
   * IS the song's progress). A shell faded all the way out is not drawn at
   * all — an open gate has NO slab (DESIGN.md) — while its children
   * (notation, door panels) still are: three skips a hidden material but
   * not the mesh's subtree. (An opacity-0 draw painted nothing yet cost a
   * draw call in every pass that saw it, and still wrote depth: a
   * translucent creature in an open gate's cell could vanish behind it.)
   * An open door's outline is its view panels' own seam
   * (entities/EntityLook createSeamMaterial), never the shell.
   * Opacity is a uniform; of these only `transparent` reaches the shader
   * program (three's OPAQUE define), so the program is re-derived only
   * when that flips — not every fade frame.
   */
  _paintShell(transparent, opacity) {
    const m = this.mesh.material;
    if (m.transparent !== transparent) {
      m.transparent = transparent;
      m.needsUpdate = true;
    }
    m.opacity = opacity;
    const u = m.uniforms;
    u.uOpacity.value = opacity;
    u.uProgress.value = this.isOpen ? 0 : this._fade;
    m.visible = (!this.isOpen && (!transparent || opacity > 0)) || this._hushFlash > 0;
  }

  /**
   * Round 24: this gate (open) just hushed a creature: its edges show once in that creature's
   * colour (`hex`, its own song's Messiaen colour), fading over HUSH_FLASH_S. An open gate draws no
   * shell, so for that second it draws its edges alone (alpha = the edge lines).
   * @param {number|string|null} hex
   */
  flashHush(hex) {
    if (!this.mesh || !this.mesh.material) return;
    const u = this.mesh.material.uniforms;
    if (!u.uHush) return;
    // round 25: messiaenColour's `main` is a NUMBER (0xRRGGBB) or null; a '#rrggbb' string is read too
    let n = 0xffffff;
    if (typeof hex === 'number' && !E25_R24) n = hex;
    else if (typeof hex === 'string') n = parseInt(hex.replace('#', ''), 16);
    // display values (the gate shader is unlit, no output encode)
    u.uHushCol.value.set(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); // eslint-disable-line no-bitwise
    this._hushFlash = 1;
    this.hushFlashes = (this.hushFlashes || 0) + 1;
    u.uHush.value = 1;
    this._paintShell(true, this.isOpen ? 0 : this.mesh.material.uniforms.uOpacity.value);
  }

  _updateHushFlash(deltaTime) {
    if (!(this._hushFlash > 0) || !this.mesh || !this.mesh.material) return;
    this._hushFlash = Math.max(0, this._hushFlash - (deltaTime || 0.016) / Gate.HUSH_FLASH_S);
    this.mesh.material.uniforms.uHush.value = this._hushFlash;
    if (this._hushFlash === 0) this._applyLook();
  }

  /** The wrong note's red on the shell now, 0..1 (decaying over the lockout). */
  get lockoutGlow() {
    return this.mesh ? this.mesh.material.uniforms.uLockout.value : 0;
  }

  /**
   * Is the player standing inside this gate's cell (same level)? The
   * occupant includes their BODY: the check extends past the cell edge by
   * the player's collision radius, because closing while their body still
   * overlaps the box would wedge them against the newly solid face — the
   * door releases only once they are fully clear.
   */
  _playerInside() {
    // The player's coordinates only mean anything in THEIR area — a gate in
    // a neighbor area can never be occupied (coordinates are per-area)
    if (this.area && this.area !== gameState.activeArea) return false;
    const { position, elevation } = gameState.player;
    const half = WORLD_SCALE / 2 + PLAYER_COLLISION_RADIUS;
    return (
      Math.round(this.position.y / ELEVATION_HEIGHT) === elevation &&
      Math.abs(position.x - this.position.x) < half &&
      Math.abs(position.z - this.position.z) < half
    );
  }

  /**
   * Red pulse on a wrong note (wordless feedback). It spans the wrong-note
   * lockout, decaying as the window runs out, so the glow doubles as the
   * "gate is resetting — wait" signifier.
   */
  _flashMismatch() {
    this._flashedSinceWake = true; // E19 (round 18): it has spoken; the wake's end leaves it be
    if (!this.mesh || !this.mesh.material) return;
    this._mismatchFlashUntil = worldNow() + Gate.MISMATCH_LOCKOUT_MS;
    this.mesh.material.uniforms.uLockout.value = 1;
  }

  _updateMismatchFlash() {
    if (!this._mismatchFlashUntil) return;
    const remaining = this._mismatchFlashUntil - worldNow();
    if (remaining > 0) {
      // Decay the red glow in step with the lockout running out.
      if (this.mesh && this.mesh.material) {
        this.mesh.material.uniforms.uLockout.value = remaining / Gate.MISMATCH_LOCKOUT_MS;
      }
      return;
    }
    this._mismatchFlashUntil = null;
    if (this.mesh && this.mesh.material) this.mesh.material.uniforms.uLockout.value = 0;
  }

  /**
   * Open the gate. Its song's loop calls it on each completed loop with
   * when the next must begin (update); called with nothing it opens by
   * fiat — open until close() (tests, scripted opens). A door's face opened
   * to match its partner holds nothing of its own (openAsPartner).
   * @param {number} [holdUntilMs] - when the next loop must have begun
   */
  open(holdUntilMs = Infinity) {
    // E25: solved = open until the player takes one of its keys (keyTaken), whatever else happens
    // eslint-disable-next-line no-param-reassign
    if (E25_ON) holdUntilMs = Infinity;
    this._fade = 0;
    this._holdUntilMs = holdUntilMs;
    this._lapseSeen = false;
    // round 13: a loop held again (a take completed while the player stood
    // in it) is no longer closing on a wrong note: E20's flag goes
    this._closeKeepsLockout = false;
    if (this.isOpen) return;
    this.isOpen = true;
    this._missing = [];
    this.openings += 1;
    // E14 (round 25): the world remembers that this gate opened (ambient voices wait for it)
    if (this.area) WorldMemory.noteOpened(this.area.id, this.gateId || this.id);
    if (E25_ON && !this.alwaysOpen) {
      // E25 (round 21, E20 retired): a solved gate never judges again, so nothing it judged before
      // outlives the opening: no red decaying on it, no lockout, no pending blame or quiet
      this._mismatchFlashUntil = null;
      this._lockoutUntilMs = 0;
      this._wakingIntoSong = false;
      this._quietBlame = null;
    }
    this._applyLook();
    // round 25: a door face opened by its partner's mirror freezes nothing more (the opening face's
    // ear already covered both faces' areas: one key set, decided in the frame the door opened)
    if (!this._openingAsPartner || E25_R24) this._e25Freeze();
  }

  /**
   * One door, two faces (PortalManager's mirror): open because the partner
   * is — held by the partner's loop (isHeldOpen), never by fiat.
   */
  openAsPartner() {
    if (this.isOpen) return; // its own loop's hold stays
    this._openingAsPartner = true;
    try {
      this.open(-Infinity);
    } finally {
      this._openingAsPartner = false;
    }
  }

  /**
   * The opening was consumed (the player walked through) or the level reset:
   * solid again, awaiting a fresh performance. A permanently-open face
   * (alwaysOpen) never closes.
   */
  close() {
    if (this.alwaysOpen) return;
    this.isOpen = false;
    this._holdUntilMs = -Infinity;
    this._lapseSeen = false;
    // A fresh crossing needs a fresh performance: drop notes heard during the
    // open window and cancel any pending mismatch flash.
    this.capturedNotes = [];
    this._trimHorizonMs = worldNow();
    this._lastJudgedStartBeat = undefined;
    this._inProgress = false;
    this._fade = 0;
    this._inProgressSinceMs = null;
    if (this._closeKeepsLockout) {
      // E20: closed by its own wrong note: one flash, one lockout, and it
      // still wakes into the sound that goes on (no second flash at once)
      this._closeKeepsLockout = false;
    } else {
      this._mismatchFlashUntil = null;
      this._lockoutUntilMs = 0;
      // E18/E19/take: a close the world caused keeps it quiet until a pause
      if (!this._quietUntilPause && !this._inQuietWindow()) this._wakingIntoSong = false;
    }
    const keptRed = Boolean(this._mismatchFlashUntil);
    if (this.mode === 'chord') {
      this._chordHeld = false;
      this._chordSinceBeat = null;
    }
    this._applyLook();
    // round 15 (E20): _applyLook zeroes the red; a kept flash shows on the
    // closed shell in this very frame, at its decayed value
    if (keptRed) this._updateMismatchFlash();
  }

  /**
   * What it has become, for core/WorldMemory (its area is being pruned):
   * open or not, until when its loop holds it, and how often it has
   * opened. What it was hearing is not kept: a performance doesn't outlive
   * its listener's area.
   * @returns {{isOpen: boolean, holdUntilMs: number, openings: number}}
   */
  saveState() {
    return {
      gateId: this.gateId,
      isOpen: this.isOpen,
      missing: [...this._missing],
      holdUntilMs: this._holdUntilMs,
      openings: this.openings,
      // E23 (round 19): its sides outlive a prune (creatures by their WorldMemory key)
      sides: {
        engaged: this._engaged,
        frozen: [...this._frozen].map(([c, set]) => [c, [...set]]),
        whole: [...this._whole],
        heardLast: [...this._heardLast],
      },
    };
  }

  /**
   * Built again from saveState: as it was left. No opening is counted (the
   * storm strikes only for a new one). Open, it holds long enough for its
   * loop (still going on: the world kept its singers' phase) to be heard
   * whole again (REBUILT_GRACE_LOOPS) — a loop already stopped then closes it.
   * @param {object} state
   */
  restoreState(state) {
    this.isOpen = this.alwaysOpen || Boolean(state.isOpen);
    this._missing = [...(state.missing || [])];
    this.openings = state.openings || 0;
    this._lapseSeen = false;
    if (state.sides) {
      this._engaged = Boolean(state.sides.engaged);
      this._frozen = new Map((state.sides.frozen || []).map(([c, keys]) => [c, new Set(keys)]));
      this._whole = new Set(state.sides.whole || []);
      this._heardLast = new Map(state.sides.heardLast || []);
      this._pside = undefined;
    }
    if (this.mode === 'chord') {
      // E17: rebuilt open, it stays open if its chord is still complete on
      // its first frame (no re-settle, no flicker); else it closes, quietly
      this._holdUntilMs = this.isOpen && state.holdUntilMs === Infinity ? Infinity : -Infinity;
      this._chordHeld = this.isOpen;
      this._chordSinceBeat = this.isOpen ? -Infinity : null;
      this._applyLook();
      return;
    }
    if (!this.isOpen) {
      this._holdUntilMs = -Infinity;
    } else if (state.holdUntilMs === Infinity || this.alwaysOpen) {
      this._holdUntilMs = Infinity;
    } else {
      const msPerBeat = 60000 / worldTempo();
      const grace = worldNow() + Gate.REBUILT_GRACE_LOOPS * this._songBeats * msPerBeat;
      this._holdUntilMs = Math.max(state.holdUntilMs ?? -Infinity, grace);
    }
    this._applyLook();
  }

  /** Paint the gate for its current open/closed state. */
  _applyLook() {
    if (this.isOpen) {
      // An open gate has NO slab — no tint (ruled 2026-07-11): transparency
      // is the game's vocabulary for "open", for linked doors and plain
      // gates alike (a door's panels melt into the world at its outline).
      // The notation stays; the red mismatch
      // flash only ever shows on the CLOSED look.
      this._paintShell(true, 0);
    } else {
      this._paintShell(false, 1);
    }
    // A fresh look carries no red: a wrong note flashes it AFTER (update)
    this.mesh.material.uniforms.uLockout.value = 0;
  }

  dispose() {
    if (this.notationDisplay) {
      this.notationDisplay.dispose();
    }
    // Unregister from listening manager
    ListeningManager.unregisterListener(this);
    super.dispose();
  }
}

Gate.GEOMETRY = GATE_GEOMETRY;
Gate.songMidis = songMidis;

export default Gate;
