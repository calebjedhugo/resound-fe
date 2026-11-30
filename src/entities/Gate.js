import * as THREE from 'three';
import ListeningManager from 'core/ListeningManager';
import { evaluatePhrasesCached, TOL_BEATS, PHRASE_GAP_BEATS } from 'core/phraseMatching';
import SongMatcher from 'core/SongMatcher';
import { soundingBeats } from 'core/noteBeats';
import gameState from 'core/GameState';
import { getDistance } from 'core/utils';
import { WORLD_SCALE, ELEVATION_HEIGHT, PLAYER_COLLISION_RADIUS } from 'core/constants';
import { midiOf } from 'core/messiaenColour';
import NotationDisplay from 'ui/NotationDisplay';
import Entity from 'entities/Entity';
import { bindAreaLight, createGateMaterial } from 'entities/EntityLook';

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
    // A permanently-open face (see puzzles/schema.md "Gate Links"): passable
    // forever, never closes — the unlocked side of a one-way door, or an
    // escape hatch. Its partner face can still be song-locked.
    this.alwaysOpen = Boolean(data.alwaysOpen);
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
    this.listeningStartTime = Date.now();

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
    if (!this._reaches(noteEvent)) return; // Too far, ignore

    // A pause before this note ends any waking into a song: what it hears
    // now starts fresh. Every sound in range counts, heard or not.
    const msPerBeat = 60000 / (gameState.musicalClock ? gameState.musicalClock.tempo : 120);
    const startMs = Number.isFinite(noteEvent.timestamp) ? noteEvent.timestamp : Date.now();
    if (startMs > this._lastSoundEndMs + PHRASE_GAP_BEATS * msPerBeat) {
      this._wakingIntoSong = false;
    }
    this._lastSoundEndMs = Math.max(
      this._lastSoundEndMs,
      startMs + soundingBeats(noteEvent) * msPerBeat
    );

    // Deaf during the wrong-note lockout: the note isn't captured at all, so
    // a correct song can't ride in behind wrong notes. See
    // MISMATCH_LOCKOUT_MS.
    if (Date.now() < this._lockoutUntilMs) return;

    // Capture the note
    this.capturedNotes.push(noteEvent);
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
    const now = Date.now();
    const lastNoteMs = take && Number.isFinite(take.lastNoteMs) ? take.lastNoteMs : now;
    const tempo = gameState.musicalClock ? gameState.musicalClock.tempo : 120;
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

    // Sliding window: forget notes older than the retention period. (A hard
    // periodic wipe used to split playbacks that straddled the boundary,
    // making slow-tempo solutions impossible.)
    const cutoff = Date.now() - Gate.CAPTURE_RETENTION_MS;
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
    const result = this.capturedNotes.length > 0 ? evaluatePhrasesCached(this) : false;

    this._inProgress = result === 'in-progress';
    if (result === true) {
      // The next loop is due where this one ended (after the song's leading
      // rest, if it has one)
      const take = this._completedTake;
      const msPerBeat = 60000 / (gameState.musicalClock ? gameState.musicalClock.tempo : 120);
      const endMs = take && Number.isFinite(take.endMs) ? take.endMs : Date.now();
      const lead = SongMatcher.targetTimeline(this.requiredSong).onsets[0]?.beat || 0;
      this._consumeTake(take);
      this._wakingIntoSong = false;
      this.open(endMs + (lead + Gate.LOOP_LATE_BEATS) * msPerBeat);
    } else if (result === 'mismatch' && this._wakingIntoSong) {
      // Woke into a song already under way: what it heard was the song's
      // middle, not a wrong note. Drop it quietly and wait for the song's
      // next start (a mismatch means no heard note could start it).
      this.capturedNotes = [];
      this._trimHorizonMs = Date.now();
      this._lastJudgedStartBeat = undefined;
    } else if (result === 'mismatch') {
      // A wrong note snaps the gate back to solid (then the red flash lands)
      this._fade = 0;
      this._inProgressSinceMs = null;
      // ...and voids the attempt: everything heard is dropped and the gate
      // goes deaf for the lockout window (see MISMATCH_LOCKOUT_MS).
      this.capturedNotes = [];
      this._trimHorizonMs = Date.now();
      this._lastJudgedStartBeat = undefined;
      this._lockoutUntilMs = Date.now() + Gate.MISMATCH_LOCKOUT_MS;
      // ...and, if the sound goes on through the lockout, it wakes into it
      // (see _wakingIntoSong)
      this._wakingIntoSong = true;
      // ...and breaks the loop: a door its loop held closes (one opened by
      // fiat stays open until close())
      if (this._holdUntilMs !== Infinity) {
        this._holdUntilMs = -Infinity;
        this._lapseSeen = true;
      }
      this._applyLook();
      this._flashMismatch();
    }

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

  /** This face's own loop: under way, or the next one not yet due. */
  _loopGoesOn() {
    return this._inProgress || Date.now() <= this._holdUntilMs;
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
    return distance <= (noteEvent.sourceRange ?? this.audibleRange);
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
    const now = Date.now();
    const msPerBeat = 60000 / (gameState.musicalClock ? gameState.musicalClock.tempo : 120);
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
      const tempo = gameState.musicalClock ? gameState.musicalClock.tempo : 120;
      const songMs = this._songBeats * (60000 / tempo);
      // Resume from the CURRENT fade level rather than restarting at opaque:
      // if judgment ever drops in-progress for a frame mid-take (onset
      // boundaries, scheduling jitter), the shell must not snap solid and
      // re-fade — that reads as negative feedback during a correct take.
      if (!this._inProgressSinceMs) this._inProgressSinceMs = Date.now() - this._fade * songMs;
      const progress =
        songMs > 0 ? Math.min(1, (Date.now() - this._inProgressSinceMs) / songMs) : 1;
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
    m.visible = !this.isOpen && (!transparent || opacity > 0);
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
    if (!this.mesh || !this.mesh.material) return;
    this._mismatchFlashUntil = Date.now() + Gate.MISMATCH_LOCKOUT_MS;
    this.mesh.material.uniforms.uLockout.value = 1;
  }

  _updateMismatchFlash() {
    if (!this._mismatchFlashUntil) return;
    const remaining = this._mismatchFlashUntil - Date.now();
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
    this._fade = 0;
    this._holdUntilMs = holdUntilMs;
    this._lapseSeen = false;
    if (this.isOpen) return;
    this.isOpen = true;
    this.openings += 1;
    this._applyLook();
  }

  /**
   * One door, two faces (PortalManager's mirror): open because the partner
   * is — held by the partner's loop (isHeldOpen), never by fiat.
   */
  openAsPartner() {
    if (this.isOpen) return; // its own loop's hold stays
    this.open(-Infinity);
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
    this._trimHorizonMs = Date.now();
    this._lastJudgedStartBeat = undefined;
    this._inProgress = false;
    this._fade = 0;
    this._inProgressSinceMs = null;
    this._mismatchFlashUntil = null;
    this._lockoutUntilMs = 0;
    this._wakingIntoSong = false;
    this._applyLook();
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
      isOpen: this.isOpen,
      holdUntilMs: this._holdUntilMs,
      openings: this.openings,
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
    this.openings = state.openings || 0;
    this._lapseSeen = false;
    if (!this.isOpen) {
      this._holdUntilMs = -Infinity;
    } else if (state.holdUntilMs === Infinity || this.alwaysOpen) {
      this._holdUntilMs = Infinity;
    } else {
      const msPerBeat = 60000 / (gameState.musicalClock ? gameState.musicalClock.tempo : 120);
      const grace = Date.now() + Gate.REBUILT_GRACE_LOOPS * this._songBeats * msPerBeat;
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

export default Gate;
