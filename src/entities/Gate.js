import * as THREE from 'three';
import ListeningManager from 'core/ListeningManager';
import { evaluatePhrasesCached, TOL_BEATS, PHRASE_GAP_BEATS } from 'core/phraseMatching';
import PhraseFollower from 'core/phraseFollower';
import SongMatcher from 'core/SongMatcher';
import { soundingBeats } from 'core/noteBeats';
import gameState from 'core/GameState';
import EventLog from 'core/EventLog';
import WorldMemory from 'core/WorldMemory';
import { creaturesOf, gatesOf, soundSourcesOf } from 'core/areaLists';
import { soundDistance } from 'core/soundPath';
import { WORLD_SCALE, ELEVATION_HEIGHT, PLAYER_COLLISION_RADIUS } from 'core/constants';
import { midiOf } from 'core/pitch';
import isSounding, { rangeOf } from 'core/sounding';
import { worldNow, worldTempo } from 'core/worldTime';
import NotationDisplay from 'ui/NotationDisplay';
import Entity from 'entities/Entity';
import { bindAreaLight, createGateMaterial } from 'entities/EntityLook';

// How long (beats) a chord gate's chord must sound, whole and alone, to open it
export const CHORD_SETTLE_BEATS = 1;
// A wrong voice flashes a chord gate again only once it has been out of the
// gate's ear for longer than this (beats)
export const CHORD_REFLASH_BEATS = 1;
const NO_NOTES = [];
// A frame longer than this (beats) is a stall: the clock jumped, not the world
const STALL_BEATS = 0.5;

/** Now, or a world time (ms), in world beats. */
const worldBeat = (ms = worldNow()) => (ms * worldTempo()) / 60000;

/** The clock's beat now (0 where there is no clock). */
const beatNow = () => (gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0);

/** Every pitch a song names, as MIDI (chords and voices walked, rests skipped). */
export function songMidis(song) {
  const midis = new Set();
  const walk = (item) => {
    if (!item) return;
    if (Array.isArray(item)) item.forEach(walk);
    else if (item.voices) item.voices.forEach((voice) => walk(voice.notes));
    else if (item.pitch) {
      const midi = midiOf(item.pitch);
      if (Number.isFinite(midi)) midis.add(midi);
    }
  };
  walk(song);
  return midis;
}

// Two creatures are the same VOICE when they sing the same song: what a gate
// remembers of a key taken from it (_missing). Per song array, which never changes.
const songKeys = new WeakMap();
function songKey(creature) {
  let key = songKeys.get(creature.song);
  if (key === undefined) {
    key = JSON.stringify(creature.song);
    songKeys.set(creature.song, key);
  }
  return key;
}

/** The pitches creature `e` sings, as MIDI. Per song array, likewise. */
const creatureMidis = new WeakMap();
function midisOf(e) {
  let midis = creatureMidis.get(e.song);
  if (!midis) {
    midis = songMidis(e.song);
    creatureMidis.set(e.song, midis);
  }
  return midis;
}

// Every gate is the same box: it fills its 3x3 cell when closed. ONE
// geometry serves every gate in every area, flagged `userData.shared` so
// Entity.dispose leaves it alone; each gate keeps its OWN material (its
// fade, charge, red and open frame are its own: entities/EntityLook).
const GATE_GEOMETRY = new THREE.BoxGeometry(3, 3, 3);
GATE_GEOMETRY.userData.shared = true;

/**
 * A gate opens on its song and STAYS OPEN until the player takes one of its
 * KEYS (DESIGN.md "Solved gates"). In short:
 *  - TIMED (default): opens on a completed performance of its song. CHORD
 *    (`mode: 'chord'`): opens once exactly its chord has sounded for a beat.
 *  - Its keys are the creatures in its ear as it opens, needed or not
 *    (_freezeKeys). They freeze: no force moves them.
 *  - Taking a key closes it, at the press of R (keyTaken); the same voice
 *    let out again in its ear opens it (_reopenIfReturned), unless the
 *    player has put a wrong voice there meanwhile (_jamsReopening), and so
 *    does its song sung afresh.
 *  - Open, it judges nothing it hears, and hushes a creature that drifts or
 *    is pushed into its field (_watchField, Creature._hushOnEntry).
 *  - Closed, a wrong note flashes it red and locks it out — unless the world
 *    changed what it hears and the player did not (wakeIntoSong,
 *    quietAfterTake).
 */
class Gate extends Entity {
  // How long heard notes stay eligible for matching (must comfortably exceed
  // the longest target phrase at the slowest supported tempo)
  static CAPTURE_RETENTION_MS = 30000;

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

  // How long its edges show the colour of a creature it hushed or lost (s)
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
    this.mode = data.mode === 'chord' ? 'chord' : 'timed';
    // Every pitch its song names (MIDI): a chord gate's chord
    this._chordSet = songMidis(data.song);
    // The song's total span in beats drives the listening fade: the shell
    // reaches full transparency exactly as the performance completes.
    this._songBeats =
      this.mode === 'chord'
        ? CHORD_SETTLE_BEATS
        : SongMatcher.targetTimeline(data.song).totalBeats || 4;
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
    // A gate may hear only NEAR itself: a source counts within the smaller
    // of its own range and this. Caps this face alone (a door's other face
    // hears its side by its own). Unset: as far as the sources carry
    this.earRange = Number.isFinite(data.earRange) && data.earRange > 0 ? data.earRange : Infinity;
    // A permanently-open face (see puzzles/schema.md "Gate Links"): passable
    // forever, never closes — the unlocked side of a one-way door, or an
    // escape hatch. Its partner face can still be song-locked.
    this.alwaysOpen = Boolean(data.alwaysOpen);
    // A door whose two faces both say so turns the player by the angle
    // between their facings (PortalManager.doorTurn)
    this.turns = Boolean(data.turns);
    this.isOpen = this.alwaysOpen;
    // Arriving through this gate ends the demo: the crossing callback shows
    // the "thanks for playing" overlay (see puzzles/schema.md "Gate Links").
    this.ending = Boolean(data.ending);

    // The songs of the keys taken from it since it last opened
    this._missing = [];
    // When the first of them was taken (beat), and the pitches (MIDI) of the
    // wrong voices the player has put in its ear since (_jamsReopening)
    this._shutBeat = -Infinity;
    this._jamPitches = new Set();
    this._awaitsKey = false; // shut for want of one, and nothing else (_lightNotes)
    // Its field while open: who was in it at the last look, and when that
    // was (_watchField)
    this._fieldNow = new Set();
    this._fieldBefore = new Set();
    this._watchStarted = false;
    this._lastWatchBeat = -Infinity;
    this._earScratch = new Set();
    this._lastFrameBeat = Infinity; // (_stalled)

    if (this.mode === 'chord') {
      this._chordSinceBeat = null; // since when its chord has sounded, whole and alone
      this._chordJudged = false; // false: the next look only records the wrong voices
      // A wrong voice is remembered by its CREATURE — the beat it was last
      // in this gate's ear, sounding or between notes — so a moving line
      // flashes once, not at every note it sings
      this._lastInEar = new Map();
      this._heardNow = new Set(); // MIDI
      this._wrongNow = new Set();
      this._wrongPitches = new Map(); // MIDI -> as it is spelled
      this._inEarNow = new Set();
    } else {
      this._follower = new PhraseFollower(data.song);
      this._flashedNotes = NO_NOTES; // what it last glowed red for
    }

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
    // A chord gate judges what SOUNDS each frame, never note events
    if (this.mode === 'chord') return;
    if (!this._reaches(noteEvent)) return; // Too far, ignore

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

    // What it shows of its song goes on through a lockout, and while open
    const taken = noteEvent.sourceEntity && noteEvent.sourceEntity.reachedFor;
    if (!taken && !this.alwaysOpen)
      this._follower.hear(noteEvent, worldBeat(startMs), noteEvent.sourceEntity);

    // Deaf during the wrong-note lockout: the note isn't captured at all, so
    // a correct song can't ride in behind wrong notes. See
    // MISMATCH_LOCKOUT_MS.
    if (worldNow() < this._lockoutUntilMs) return;

    // A creature the pole is reaching for opens nothing any more (singerTaken)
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
      gatesOf(this.area.entities).find((g) => g !== this && g.gateId === this.link.gateId) || null
    );
  }

  /** The door's other face, whose ears it shares (one-way pairs too), or null. */
  _earPartner() {
    if (!this.link) return null;
    return (
      this._sameAreaPartner() ||
      (gameState.world && gameState.world.partnerOf ? gameState.world.partnerOf(this) : null)
    );
  }

  /**
   * One frame. OPEN, a gate judges nothing: it only watches its field. SHUT,
   * a correct performance in progress FADES the shell toward transparency
   * (wordless "it hears you" — previewing the open state), a completed one
   * opens it, and a wrong note snaps it back to solid with the red flash.
   */
  update(deltaTime) {
    this._bindLight();
    this._updateMismatchFlash();
    this._updateHushFlash(deltaTime);
    this._watchField();
    if (this._stalled() && !this.isOpen) {
      if (this._follower) this._follower.clear();
      this.wakeIntoSong();
    }
    if (!this.isOpen) this._reopenIfReturned();
    if (this.isOpen && !this.alwaysOpen) {
      if (this.capturedNotes.length > 0) this.capturedNotes = [];
      this._inProgress = false;
      this._fade = 0;
      this._lightNotes(deltaTime);
      return;
    }

    if (this.mode === 'chord') this._judgeChord();
    else this._judgePerformance();
    this._updateFade(deltaTime);
    this._lightNotes(deltaTime);
  }

  /** Lit by its own area's singing creatures (known once it is placed). */
  _bindLight() {
    if (!this.area || this._litBy === this.area || !this.mesh) return;
    this._litBy = this.area;
    bindAreaLight(this.mesh.material, this.area.light);
  }

  /** Its look in an area that is only looked at (Area.becomeScenery). */
  standAsScenery() {
    this._bindLight();
    if (this.isOpen) this._lightNotes();
  }

  /**
   * The notes it hears right turn green on its staff, and wrong ones are
   * written there in red: a chord gate's while it hears them, a timed gate's
   * until its song comes round to them again (core/phraseFollower), under a
   * bar that moves with the song. Solved, all are green, until it shuts. (A
   * face that is always open was never solved.)
   */
  _lightNotes(deltaTime = 0.016) {
    if (this.alwaysOpen) return;
    let isLit = null;
    let wrong = NO_NOTES;
    let beat = null;
    let whole; // is every note of its song right?
    if (this.mode === 'chord') {
      whole = [...this._chordSet].every((midi) => this._heardNow.has(midi));
      isLit = ({ midi }) => this._heardNow.has(midi);
      if (this._wrongPitches.size > 0) {
        wrong = [...this._wrongPitches.values()].map((pitch) => ({ pitch, beat: 0 }));
      }
    } else {
      const ear = this._sourcesInEar(this._earScratch, false);
      const view = this._follower.view(worldBeat(), (singer) => this._stillSings(singer, ear));
      isLit = ({ key }) => view.right.has(key);
      ({ wrong, beat } = view);
      whole = this._follower.targets.every(({ key }) => view.right.has(key));
      // It knows nothing of what it hears: what it glows red for
      if (view.right.size === 0 && this._mismatchFlashUntil) wrong = this._flashedNotes;
    }
    // Its key put back opens it (_reopenIfReturned): no note is in the way,
    // so none is red but those that jam it, until its whole song is there and
    // no key is on its way into or out of the pole (it sings there too)
    this._awaitsKey = this.shutByTake && (!whole || this._keyInPassing());
    if (this._awaitsKey) wrong = wrong.filter((n) => this._jamPitches.has(midiOf(n.pitch)));
    if (this.isOpen) {
      isLit = () => true;
      wrong = NO_NOTES;
      beat = null;
    }
    this.notationDisplay.showHeard(isLit, wrong, deltaTime, beat);
  }

  /** Can a singer this gate heard still be heard (the next time it sings)? */
  _stillSings(singer, ear) {
    if (singer.type !== 'creature') return true; // (a fountain never leaves)
    if (singer.reachedFor) return false;
    // Through a door it is in the ear only while it sounds
    return ear.has(singer) || (singer.area !== this.area && Gate._stillThere(singer));
  }

  /**
   * Did the clock jump since its last frame (a stalled machine, a tab come
   * back to)? The notes that fell in it come late and all at once, and every
   * voice seems long gone from its ear: no wrong note, so it wakes into them.
   */
  _stalled() {
    if (!gameState.musicalClock) return false;
    const beat = gameState.musicalClock.getCurrentBeat();
    const jumped = beat - this._lastFrameBeat > STALL_BEATS;
    this._lastFrameBeat = beat;
    return jumped;
  }

  /** A timed gate judges what it has heard against its song. */
  _judgePerformance() {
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
    this._rearmIfDue();
    this._endWake();

    // Segment everything heard into silence-delimited phrases and compare
    // against the target: `true` = the whole song landed, 'in-progress' = a
    // correct performance is underway, 'mismatch' = a wrong utterance ended.
    // (Re-judged only when the verdict could have changed.)
    let result = this.capturedNotes.length > 0 ? evaluatePhrasesCached(this) : false;
    // A drone is reported once a bar, but it sounds all through it: a wrong
    // one is in the way of a song shorter than its bar too
    if ((result === true || result === 'in-progress') && this._wrongDrone()) result = 'mismatch';

    this._inProgress = result === 'in-progress';
    if (result === true) {
      const take = this._completedTake;
      this._consumeTake(take);
      this._wakingIntoSong = false;
      this._quietUntilPause = false;
      // Every singer must still be in the world (one taken, or pruned with
      // its area, in mid-song opens nothing)
      const singers =
        take && take.singers ? [...take.singers].filter((s) => s.type === 'creature') : [];
      if (singers.every(Gate._stillThere)) this.open({ singers });
    } else if (result === 'mismatch') {
      const quiet = this._inQuietWindow();
      const heardMiddle = this._wakingIntoSong || quiet;
      this._forgetHeard();
      if (heardMiddle) {
        // What it heard was the middle of a song already under way, or a
        // change the world made (wakeIntoSong, quietAfterTake), not a wrong
        // note: dropped quietly, and it waits for the song's next start (a
        // mismatch means no heard note could start it)
        if (quiet) {
          this._wakingIntoSong = true;
          this._quietUntilPause = true;
        }
      } else {
        // A wrong note snaps the gate back to solid, flashes it red, voids
        // the attempt and leaves it deaf for the lockout window (see
        // MISMATCH_LOCKOUT_MS) — and, if the sound goes on through that, it
        // wakes into it (see _wakingIntoSong)
        this._lockoutUntilMs = worldNow() + Gate.MISMATCH_LOCKOUT_MS;
        this._wakingIntoSong = true;
        this._rejectWrongNote();
      }
    }
  }

  /** Is a drone on a pitch its song never has sounding in its ear? */
  _wrongDrone() {
    for (const e of this._sourcesInEar(this._earScratch)) {
      if (e.drone && !e.reachedFor && !e.hushed && !this._chordSet.has(midiOf(e.dronePitch))) {
        return true;
      }
    }
    return false;
  }

  /** Drop everything heard: nothing before now is judged again. */
  _forgetHeard() {
    this.capturedNotes = [];
    this._trimHorizonMs = worldNow();
    this._lastJudgedStartBeat = undefined;
  }

  /** Solid again, whatever had faded, and red (unless it only awaits a key, and nothing jams it). */
  _rejectWrongNote() {
    this._fade = 0;
    this._inProgressSinceMs = null;
    this._applyLook();
    if (this._follower) this._flashedNotes = this._follower.newest();
    if (!this._awaitsKey || this._jamPitches.size > 0) this._flashMismatch();
  }

  // --- Quiet: when a mismatch is not the player's mistake -------------------

  /**
   * The world changed what this gate can hear, and the player did not (its
   * area was built, an area one of its doors leads into was built or pruned,
   * the pulse moved: PortalManager). A timed gate wakes into whatever sounds
   * — no flash until a pause or an opening; a correct take still opens it —
   * as if a sound went on until `settleBeat`, by when every creature it can
   * hear has started a song of its own: what it hears before that is the
   * middle of a song. A chord gate records what sounds on its next frame
   * instead of flashing it.
   * @param {number} settleBeat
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
    const ahead = Math.max(1, settleBeat - beat);
    this._lastSoundEndMs = Math.max(this._lastSoundEndMs, worldNow() + ahead * msPerBeat);
    // What it wakes among, and when the wake ends (_endWake). A second wake
    // before the first ends keeps the first's sources — what was there
    // before ANY change — and the later end
    if (this._wakeEndBeat === undefined) {
      this._flashedSinceWake = false;
      this._wakeSourcesPending = true;
      this._wakeAreas = Gate._worldAreas();
    }
    this._wakeFromMs = worldNow() + Math.max(0, settleBeat - beat) * msPerBeat;
    this._wakeEndBeat = Math.max(
      this._wakeEndBeat ?? -Infinity,
      Math.max(settleBeat, beat) + this._songBeats + 0.5
    );
  }

  /**
   * A wake excuses only what was already in the gate's ear when it began. At
   * its end, if the creatures in the ear are not the ones it woke among (one
   * came in or left: the player's act, or drift), it judges again from the
   * settle beat on, so a lasting wrong state that arose meanwhile flashes
   * once. Unchanged, it stays quiet until a pause.
   */
  _endWake() {
    if (this._wakeEndBeat === undefined || !gameState.musicalClock) return;
    if (this._wakeSourcesPending) {
      // Read on the first frame after the wake: the doors are rebuilt by then
      this._wakeSourcesPending = false;
      this._wakeSources = this._sourcesThroughout(this._sourcesInEar(this._earScratch, false));
    }
    if (gameState.musicalClock.getCurrentBeat() < this._wakeEndBeat) return;
    const before = this._sourcesThroughout(this._wakeSources || new Set());
    const now = this._sourcesThroughout(this._sourcesInEar(this._earScratch, false));
    const spoke = this._flashedSinceWake; // a flash since then already told the player
    this.cancelWakeCheck();
    if (spoke || (now.size === before.size && [...now].every((e) => before.has(e)))) return;
    this._endQuiet();
    if (!this.isOpen) {
      const from = this._wakeFromMs ?? worldNow();
      this.capturedNotes = this.capturedNotes.filter((n) => n.timestamp >= from);
      this._trimHorizonMs = Math.max(this._trimHorizonMs ?? -Infinity, from);
    }
  }

  /**
   * Of `sources`, the creatures whose area has been loaded since the wake
   * began: an area built or pruned meanwhile is no change in the ear.
   */
  _sourcesThroughout(sources) {
    const loaded = Gate._worldAreas();
    const kept = new Set();
    for (const e of sources) {
      const throughout =
        e.area &&
        (!loaded || loaded.has(e.area)) &&
        (!this._wakeAreas || this._wakeAreas.has(e.area));
      if (throughout) kept.add(e);
    }
    return kept;
  }

  /**
   * The player's own take or release in this gate's ear settles its pending
   * wake: from then on that act decides what it may flash.
   */
  cancelWakeCheck() {
    this._wakeEndBeat = undefined;
    this._wakeSources = null;
    this._wakeAreas = null;
    this._wakeSourcesPending = false;
  }

  /**
   * The player took a voice from this timed gate's ear: what breaks off is
   * their doing, never a wrong note. It wakes into the sound that goes on.
   */
  quietAfterTake() {
    if (this.alwaysOpen || this.mode === 'chord') return;
    this.cancelWakeCheck();
    this._rearmAtBeat = undefined;
    const beat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    this.quietUntil(beat + this._songBeats + 0.5);
    this._wakingIntoSong = true;
    this._quietUntilPause = true;
    this._lastSoundEndMs = Math.max(this._lastSoundEndMs, worldNow() + 60000 / worldTempo());
  }

  /**
   * A release in this gate's ear (core/AbsorbManager noteRelease): at `beat`,
   * if nothing correct is under way, it stops excusing what it hears — the
   * player's latest act is that release, so the next wrong note flashes.
   * @param {number} beat
   */
  rearmAt(beat) {
    this._rearmAtBeat = beat;
  }

  _rearmIfDue() {
    if (this._rearmAtBeat === undefined || !gameState.musicalClock) return;
    if (gameState.musicalClock.getCurrentBeat() < this._rearmAtBeat) return;
    this._rearmAtBeat = undefined;
    if (!this.isOpen && !this._inProgress) this._endQuiet();
  }

  /** Nothing is excused any more: what it hears is judged. */
  _endQuiet() {
    this._wakingIntoSong = false;
    this._quietUntilPause = false;
    this._quietUntilBeat = undefined;
    this._lastJudgedStartBeat = undefined;
  }

  /** Is the world clock inside this gate's quiet window? */
  _inQuietWindow() {
    if (this._quietUntilBeat === undefined || !gameState.musicalClock) return false;
    if (gameState.musicalClock.getCurrentBeat() <= this._quietUntilBeat) return true;
    this._quietUntilBeat = undefined;
    return false;
  }

  /**
   * Excuse mismatches until `beat` (an open window that runs longer stands).
   * @param {number} beat
   */
  quietUntil(beat) {
    if (this._quietUntilBeat === undefined || this._quietUntilBeat < beat) {
      this._quietUntilBeat = beat;
    }
  }

  // --- Its ear --------------------------------------------------------------

  /**
   * Is a sound within its range of this gate (or of a same-area partner
   * face: one door, two ears)? The rule every heard note goes by.
   */
  _reaches(noteEvent) {
    const { sourcePosition, sourceRange } = noteEvent;
    const distance = (noteEvent.extraDistance || 0) + this._distanceTo(sourcePosition);
    return distance <= Math.min(sourceRange ?? this.audibleRange, this.earRange);
  }

  /** From this face or its same-area partner, whichever is nearer as sound goes. */
  _distanceTo(position, partner = this._sameAreaPartner()) {
    const distance = soundDistance(this.area, this.position, position);
    return partner
      ? Math.min(distance, soundDistance(partner.area, partner.position, position))
      : distance;
  }

  /** Would it hear creature `e`, of its own area, standing at `position`? */
  hearsAt(e, position) {
    return this._distanceTo(position) <= Math.min(rangeOf(e, this.audibleRange), this.earRange);
  }

  /**
   * Does `face` (this gate, or its door's other face) hear a source of
   * another area through a door (PortalManager.seamSourcesFor)? A door hears
   * the area across it only by its other face's own ears: this face skips
   * what comes from there, through the door itself or round by another one.
   */
  _hearsThroughDoors(face, partner, source) {
    if (partner && partner.area !== face.area) {
      if (source.doorPosition === face.position) return false;
      if (source.entity && source.entity.area === partner.area) return false;
    }
    const distance =
      source.extraDistance + soundDistance(face.area, face.position, source.doorPosition);
    return distance <= Math.min(source.range ?? this.audibleRange, face.earRange);
  }

  /**
   * The creatures in this gate's ear now, sounding or between notes: within
   * range of this face or of the door's other face (each hears its own
   * area), and through its areas' other doors with `seams`. Not those in the
   * pole; one just let out (dormant until the pole is back) counts.
   * @param {Set<object>} out - emptied, filled and returned
   * @param {boolean} seams
   */
  _sourcesInEar(out = new Set(), seams = true) {
    out.clear();
    const partner = this._earPartner();
    this._addSourcesOf(this, partner, out, seams);
    if (partner && partner.area && partner.area !== this.area) {
      this._addSourcesOf(partner, partner, out, seams);
    }
    return out;
  }

  _addSourcesOf(face, partner, out, seams) {
    const { area } = face;
    if (!area) return;
    const sameAreaPartner = face._sameAreaPartner();
    for (const e of creaturesOf(area.entities)) {
      if (!e.silenced) {
        const range = Math.min(rangeOf(e, this.audibleRange), face.earRange);
        if (face._distanceTo(e.position, sameAreaPartner) <= range) out.add(e);
      }
    }
    if (!seams || !gameState.world || !gameState.world.seamSourcesFor) return;
    for (const source of gameState.world.seamSourcesFor(area)) {
      if (this._hearsThroughDoors(face, partner, source)) out.add(source.entity);
    }
  }

  /** Is creature `c` in this gate's ear? */
  _hearsCreature(c) {
    return !c.silenced && this._sourcesInEar(this._earScratch).has(c);
  }

  /**
   * The pitches SOUNDING in this gate's ear now, as MIDI (a chord gate's
   * judging): each source within ITS OWN range of this face or of the door's
   * other face, and through its areas' other doors. Duplicates are one pitch.
   * @param {Set<number>} out - emptied, filled and returned
   * @param {?Set<object>} wrong - emptied and filled with the sources of
   *   pitches outside the chord
   * @param {?Set<object>} inEar - emptied and filled with every source in the
   *   ear, sounding or not
   */
  _collectHeard(out, wrong = null, inEar = null) {
    out.clear();
    if (wrong) {
      wrong.clear();
      this._wrongPitches.clear();
    }
    if (inEar) inEar.clear();
    const partner = this._earPartner();
    this._addHeardBy(this, partner, out, wrong, inEar);
    if (partner && partner.area) this._addHeardBy(partner, partner, out, wrong, inEar);
    return out;
  }

  _addHeardBy(face, partner, out, wrong, inEar) {
    const { area } = face;
    if (!area) return;
    const add = (source, note) => {
      if (inEar) inEar.add(source);
      if (!note) return;
      const midi = midiOf(note.pitch);
      out.add(midi);
      if (wrong && !this._chordSet.has(midi)) {
        wrong.add(source);
        this._wrongPitches.set(midi, note.pitch);
      }
    };
    const sameAreaPartner = face._sameAreaPartner();
    for (const e of soundSourcesOf(area.entities)) {
      const note = isSounding(e) ? e.currentNote : null;
      // A wrong note holds it shut until its singer sings a right one: a
      // voice between notes is no hole in it (ruled 2026-12-29)
      if (!note && wrong && this._restsOnWrong(e) && this._faceHears(face, e, sameAreaPartner)) {
        wrong.add(e);
        this._wrongPitches.set(midiOf(e.currentNote.pitch), e.currentNote.pitch);
      }
      if (note || (inEar && e.type === 'creature' && !e.silenced)) {
        if (this._faceHears(face, e, sameAreaPartner)) add(e, note);
      }
    }
    if (!gameState.world || !gameState.world.seamSourcesFor) return;
    for (const source of gameState.world.seamSourcesFor(area)) {
      if (this._hearsThroughDoors(face, partner, source)) add(source.entity, source.note);
    }
  }

  /** Is creature `e` between notes, the last one not in its chord? */
  _restsOnWrong(e) {
    return (
      e.type === 'creature' &&
      Boolean(e.currentNote) &&
      !e.silenced &&
      !e.hushed &&
      !e.ambient &&
      !this._chordSet.has(midiOf(e.currentNote.pitch))
    );
  }

  /** Is a source of `face`'s own area within its ear? */
  _faceHears(face, e, sameAreaPartner) {
    const range = Math.min(rangeOf(e, this.audibleRange), face.earRange);
    return face._distanceTo(e.position, sameAreaPartner) <= range;
  }

  /**
   * A chord gate judges what sounds now: it opens once exactly its chord has
   * sounded for CHORD_SETTLE_BEATS, and flashes for a wrong voice new to its
   * ear (or back after CHORD_REFLASH_BEATS out of it).
   */
  _judgeChord() {
    const clock = gameState.musicalClock;
    const beat = clock ? clock.getCurrentBeat() : worldNow() / 500;
    const heard = this._collectHeard(this._heardNow, this._wrongNow, this._inEarNow);
    let flash = false;
    for (const source of this._wrongNow) {
      const last = this._lastInEar.get(source);
      if (this._chordJudged && (last === undefined || beat - last > CHORD_REFLASH_BEATS)) {
        flash = true;
      }
    }
    for (const source of this._inEarNow) this._lastInEar.set(source, beat);
    if (this._lastInEar.size > 64) {
      for (const [source, last] of this._lastInEar) {
        if (beat - last > 8) this._lastInEar.delete(source);
      }
    }
    this._chordJudged = true;

    // Heard and named are sets: the same size with nothing wrong = the chord
    const complete = this._wrongNow.size === 0 && heard.size === this._chordSet.size;
    if (!complete) this._chordSinceBeat = null;
    else if (this._chordSinceBeat === null) this._chordSinceBeat = beat;
    const settled = complete && beat - this._chordSinceBeat >= CHORD_SETTLE_BEATS;
    this._inProgress = complete && !settled && !this.isOpen;
    if (settled && !this.isOpen && !this._poleTaking()) this.open();
    if (flash && !this.isOpen) this._rejectWrongNote();
  }

  // --- Its keys -------------------------------------------------------------

  /**
   * The door's identity in a key's `_frozenBy`, the same from either face:
   * the lesser of the two faces' "<puzzleId>:<gateId>", from the LEVEL DATA,
   * never from what is loaded (a face rebuilt while its partner's area is
   * not must still know its keys).
   * @returns {string}
   */
  doorKey() {
    if (this._doorKey && this._doorKeyArea === this.area) return this._doorKey;
    const mine = `${this.area ? this.area.id : '?'}:${this.gateId || this.id}`;
    let key = mine;
    if (this.link && this.link.puzzleId && this.link.gateId) {
      const theirs = `${this.link.puzzleId}:${this.link.gateId}`;
      if (theirs < mine) key = theirs;
    }
    this._doorKey = key;
    this._doorKeyArea = this.area;
    return key;
  }

  /** The world's loaded areas as a Set, or null where there is no world. */
  static _worldAreas() {
    return gameState.world && gameState.world._areas
      ? new Set(gameState.world._areas.values())
      : null;
  }

  /** Every loaded area (the active one alone where there is no world). */
  static _loadedAreas() {
    const areas = Gate._worldAreas();
    if (areas && areas.size > 0) return [...areas];
    return gameState.activeArea ? [gameState.activeArea] : [];
  }

  /**
   * It opened: its KEYS are every creature in its ear now, needed or not (the
   * rule a player can see: it was here when it opened, and it froze), and
   * every singer of the take that opened it, one pushed out of its ear before
   * the song ended too. Frozen until the player takes it, or until the gate
   * opens anew. Never one the pole is already reaching for.
   * @param {Creature[]} singers
   * @param {?Creature[]} returned - keys put back (_reopenIfReturned): these
   *   join the ones that never left
   */
  _freezeKeys(singers, returned) {
    if (this.alwaysOpen) return;
    const key = this.doorKey();
    if (!returned) this._thawKeys();
    for (const e of returned || new Set([...this._sourcesInEar(), ...singers])) {
      if (e.type === 'creature' && !e.reachedFor) {
        if (!e._frozenBy) e._frozenBy = new Set();
        e._frozenBy.add(key);
      }
    }
  }

  /** The creatures of its last opening are its keys no longer. */
  _thawKeys() {
    const key = this.doorKey();
    for (const area of Gate._loadedAreas()) {
      for (const e of creaturesOf(area.entities)) if (e._frozenBy) e._frozenBy.delete(key);
    }
  }

  /**
   * The player takes `creature`: every gate it is a key of CLOSES, both faces
   * of a door. Called at the PRESS of R (core/AbsorbManager), before the
   * player can take another step, so nobody walks a key through its own gate
   * while the pole is still reaching. Put back, it opens them again
   * (_reopenIfReturned), so no take is ever final.
   * @param {Creature} creature
   */
  static keyTaken(creature) {
    const keys = creature._frozenBy;
    if (!keys || keys.size === 0) return;
    const loaded = new Set();
    const away = new Set(keys); // faces not loaded: closed when they are built again
    for (const area of Gate._loadedAreas()) {
      for (const gate of gatesOf(area.entities)) {
        if (!gate.alwaysOpen && keys.has(gate.doorKey())) {
          loaded.add(`${area.id}:${gate.gateId || gate.id}`);
          if (gate.link) away.add(`${gate.link.puzzleId}:${gate.link.gateId}`);
          gate._closeForTake(creature);
        }
      }
    }
    for (const face of away) {
      if (!loaded.has(face)) WorldMemory.closeGate(face, songKey(creature), beatNow());
    }
    keys.clear();
  }

  /** Closed by the take of a key: nothing red, its edges lit once in the
   * colour of the voice that left. */
  _closeForTake(creature) {
    if (this._missing.length === 0) this._shutBeat = beatNow();
    this._missing.push(songKey(creature));
    if (!this.isOpen) return; // another of its keys was taken before this one
    if (this.mode === 'chord') this._chordJudged = false;
    else this.quietAfterTake();
    this.close();
    this.flashHush(creature.ownHarmony().main);
  }

  /**
   * The pole takes `creature` (called at the PRESS of R): what it sang opens
   * no gate any more. A closed timed gate judges notes it has already heard,
   * so R late in the song would else put the key in the pole, open the gate
   * on its notes, and let the player walk it through. Its notes are VOIDED,
   * not removed: a take that needs one fails, quietly; the others' notes
   * count as ever, and a wrong voice's still jam the takes they fell in
   * (taking a jammer opens nothing after the fact).
   * @param {Creature} creature
   */
  static singerTaken(creature) {
    for (const area of Gate._loadedAreas()) {
      for (const gate of gatesOf(area.entities)) {
        if (gate.mode !== 'chord' && !gate.isOpen) gate._voidNotesOf(creature);
      }
    }
  }

  _voidNotesOf(creature) {
    const sang = this.capturedNotes.some((n) => n.sourceEntity === creature);
    if (!sang && !this._hearsCreature(creature)) return;
    if (sang) {
      // (a new array: core/phraseMatching caches its verdict by it)
      this.capturedNotes = this.capturedNotes.map((n) =>
        n.sourceEntity === creature ? { ...n, voided: true } : n
      );
    }
    this.quietAfterTake();
  }

  /** Is a take's singer still in the world: loaded, not in the pole nor reached for? */
  static _stillThere(creature) {
    return (
      !creature.silenced &&
      !creature.reachedFor &&
      Gate._loadedAreas().some((area) => area.entities.includes(creature))
    );
  }

  /** Is the pole on its way to a creature in this gate's ear? It is as good
   * as gone: a chord it completes opens nothing. */
  _poleTaking() {
    for (const e of this._sourcesInEar(this._earScratch)) if (e.reachedFor) return true;
    return false;
  }

  /** Shut because the player took a key of it, and not opened since
   * (CollisionDetector.shutGateBlocks) */
  get shutByTake() {
    return !this.isOpen && this._missing.length > 0;
  }

  /**
   * Every key taken from it is back in its ear — the same song will do,
   * whoever sings it: it opens again, and those are its keys. Only a wrong
   * voice the player put there SINCE it shut keeps it shut (_jamsReopening).
   * One that was there before does not: left on the far side, it would jam a
   * gate nobody can reach any more.
   */
  _reopenIfReturned() {
    this._jamPitches.clear();
    if (this._missing.length === 0) return;
    const inEar = this._sourcesInEar(this._earScratch);
    for (const e of inEar) if (this._jamsReopening(e)) this._addWrongPitches(e, this._jamPitches);
    if (this._jamPitches.size > 0) return;
    const returned = [];
    for (const song of this._missing) {
      let back = null;
      for (const e of inEar) {
        if (this._isPutBack(e) && !returned.includes(e) && songKey(e) === song) {
          back = e;
          break;
        }
      }
      if (!back) return;
      returned.push(back);
    }
    this.open({ returned });
  }

  /**
   * Is `e` a wrong voice the player let out, or pushed, into its ear since it
   * shut (ruled 2026-12-29)? Where they could put it they can take it, so
   * this never leaves a gate shut for good.
   */
  _jamsReopening(e) {
    return (
      e.type === 'creature' &&
      Number.isFinite(e.handledBeat) &&
      e.handledBeat > this._shutBeat &&
      !e.held &&
      !e.hushed &&
      !e.reachedFor &&
      this._addWrongPitches(e)
    );
  }

  /**
   * Does creature `e`'s song have a pitch its own never has?
   * @param {?Set<number>} into - given those pitches (MIDI)
   */
  _addWrongPitches(e, into = null) {
    let any = false;
    for (const midi of midisOf(e)) {
      if (!this._chordSet.has(midi)) {
        any = true;
        if (into) into.add(midi);
      }
    }
    return any;
  }

  /** Is a key taken from it still in its ear: the pole on its way to it, or
   * letting it out? */
  _keyInPassing() {
    for (const e of this._sourcesInEar(this._earScratch)) {
      if ((e.held || e.reachedFor) && this._missing.includes(songKey(e))) return true;
    }
    return false;
  }

  /** Let out by the pole and singing, not a key it still has? */
  _isPutBack(e) {
    return (
      e.type === 'creature' &&
      !e.held &&
      !e.hushed &&
      !e.reachedFor &&
      !(e._frozenBy && e._frozenBy.has(this.doorKey()))
    );
  }

  /**
   * An open gate's field admits nothing new. Creature._hushOnEntry catches
   * drifts and pushes as they happen; this catches anything else: a creature
   * of its own area (a door's other face watches its side) that is in its
   * ear now, was not at its previous look, and was already in the world then
   * — so one built, rebuilt or let out inside the field is no entry. Its
   * keys, and one still in the pole, never are.
   */
  _watchField() {
    if (this.alwaysOpen) return;
    const now = this._fieldNow;
    const before = this._fieldBefore;
    if (!this.isOpen) {
      before.clear();
      this._lastWatchBeat = -Infinity;
      return;
    }
    this._sourcesInEar(now, false);
    // The first look of a face just built only learns who is there
    if (this._watchStarted) {
      const key = this.doorKey();
      for (const e of now) {
        const entered =
          !e.hushed &&
          !e.held &&
          e.area === this.area &&
          !before.has(e) &&
          e._placedBeat < this._lastWatchBeat &&
          !(e._frozenBy && e._frozenBy.has(key));
        if (entered) e.hush(this);
      }
    }
    this._watchStarted = true;
    this._lastWatchBeat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    before.clear();
    for (const e of now) if (!e.hushed) before.add(e);
  }

  // --- How it looks ---------------------------------------------------------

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
   * length; a chord gate, the pitches it hears), as MIDI numbers pushed onto
   * `out` — the harmony whose colour the storm shows while the gate is being
   * solved. Visual only.
   * @param {number[]} out
   * @returns {number[]} out
   */
  soundingHeardInto(out) {
    if (this.mode === 'chord') {
      for (const midi of this._heardNow) out.push(midi);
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
   * Its edges show once in a creature's own colour, fading over HUSH_FLASH_S:
   * the gate that hushed it, or that it was a key of when the pole took it.
   * An open gate draws no shell, so for that second it draws its edges alone.
   * @param {?number} colour - 0xRRGGBB (messiaenColour's `main`; null = white)
   */
  flashHush(colour) {
    if (!this.mesh || !this.mesh.material) return;
    const u = this.mesh.material.uniforms;
    const hex = colour ?? 0xffffff;
    // Display values: the gate's shader is unlit, with no output encode
    // eslint-disable-next-line no-bitwise
    u.uHushCol.value.set((hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
    this._hushFlash = 1;
    u.uHush.value = 1;
    this._paintShell(true, this.isOpen ? 0 : u.uOpacity.value);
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
  _logged() {
    return { area: this.area ? this.area.id : null, gate: this.gateId || this.id };
  }

  _flashMismatch() {
    this._flashedSinceWake = true; // (_endWake)
    EventLog.add('gate-flash', this._logged());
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

  // --- Opening and closing --------------------------------------------------

  /**
   * Open the gate: until the player takes one of its keys (keyTaken).
   * @param {{singers?: Creature[], returned?: Creature[], asPartner?: boolean}} [how]
   *   the singers of the take that opened it; its keys put back; or a door's
   *   face following the other one
   */
  open({ singers = [], returned = null, asPartner = false } = {}) {
    this._fade = 0;
    if (this.isOpen) return;
    this.isOpen = true;
    this._missing = [];
    this.openings += 1;
    EventLog.add('gate-open', this._logged());
    // The world remembers it opened: ambient voices wait for that
    if (this.area) WorldMemory.noteOpened(this.area.id, this.gateId || this.id);
    // Nothing it judged before outlives the opening
    this._mismatchFlashUntil = null;
    this._lockoutUntilMs = 0;
    this._wakingIntoSong = false;
    this._applyLook();
    // The face that opened first froze the door's keys, for both faces
    if (!asPartner) this._freezeKeys(singers, returned);
  }

  /** One door, two faces (PortalManager's mirror): open because the partner is. */
  openAsPartner() {
    this.open({ asPartner: true });
  }

  /**
   * Solid again, awaiting a fresh performance (a key was taken, the partner
   * face closed). A permanently-open face (alwaysOpen) never closes.
   */
  close() {
    if (this.alwaysOpen) return;
    if (this.isOpen) EventLog.add('gate-shut', this._logged());
    this.isOpen = false;
    this._forgetHeard();
    this._inProgress = false;
    this._fade = 0;
    this._inProgressSinceMs = null;
    this._chordSinceBeat = null;
    this._mismatchFlashUntil = null;
    this._lockoutUntilMs = 0;
    // (quieted by a take, it stays so until a pause)
    if (!this._quietUntilPause && !this._inQuietWindow()) this._wakingIntoSong = false;
    this._applyLook();
  }

  /**
   * What it has become, for core/WorldMemory (its area is being pruned). What
   * it was hearing is not kept: a performance doesn't outlive its listener's
   * area.
   * @returns {{gateId: ?string, isOpen: boolean, missing: string[], shutBeat: ?number, openings: number}}
   */
  saveState() {
    return {
      gateId: this.gateId,
      isOpen: this.isOpen,
      missing: [...this._missing],
      shutBeat: this._missing.length > 0 ? this._shutBeat : null,
      openings: this.openings,
    };
  }

  /**
   * Built again from saveState: as it was left. No opening is counted (the
   * storm strikes only for a new one).
   * @param {object} state
   */
  restoreState(state) {
    this.isOpen = this.alwaysOpen || Boolean(state.isOpen);
    this._missing = [...(state.missing || [])];
    this._shutBeat = state.shutBeat ?? -Infinity;
    this.openings = state.openings || 0;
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

export default Gate;
