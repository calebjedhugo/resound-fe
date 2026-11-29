import AudioPrewarm from 'core/AudioPrewarm';
import gameState from 'core/GameState';
import ListeningManager from 'core/ListeningManager';
import HarmonyAnalyzer from 'core/HarmonyAnalyzer';
import SongMatcher from 'core/SongMatcher';
import resolveSlide from 'core/SlideResolver';
import memoizeOnEntityList from 'core/entityListMemo';
import { reachScore } from 'core/poleReach';
import { messiaenColourCached, midiOf, registerLuminosity } from 'core/messiaenColour';
import { getDistance, getDistanceVolume } from 'core/utils';
import {
  ABSORB_RANGE_PERCENTAGE,
  DEFAULT_CREATURE_MAX_SPEED,
  DEFAULT_CREATURE_SIZE,
  CREATURE_DECELERATION,
  CREATURE_REST_VELOCITY,
  CREATURE_PHYSICS_PASSES,
  ATTRACTION_FORCE_STRENGTH,
  REPULSION_FORCE_STRENGTH,
  ELEVATION_HEIGHT,
  PUSH_MAX_STEP,
} from 'core/constants';
import { getFloorY, getEffectiveElevation } from 'core/ElevationMovement';
import Entity from 'entities/Entity';
import CreatureLook from 'entities/CreatureLook';
import { createCreatureVoice } from 'core/creatureVoice';
import { pushAhead } from 'core/CreaturePush';

// A pushed creature's collision rules on top of its own (Creature.push,
// CollisionDetector.checkCollision): the player pushing it is not in its way
const PUSH_RULES = Object.freeze({ ignorePlayer: true });

// A note counts as sounding this long (beats) past its notated end, so the
// frame or two between one note's end and the next onset's callback (the
// instrument runs on timers, the clock on frames) never reads as silence.
const NOTE_END_GRACE_BEATS = 0.08;

// The entities of a list (an area's) that can ever sound: the ones with an
// instrument, which only their constructor gives them (creatures,
// fountains). Walls and gates are most of a list and never sound, and
// forEachSoundSource runs several times per frame per singing creature, so
// it walks this instead — in list order, the order sources are visited in.
const soundCapable = memoizeOnEntityList((entities) =>
  entities.filter((entity) => entity.instrument)
);

/** A song's first element's length in beats (a chord: its shortest note). */
function firstElementBeats(song) {
  const first = song[0];
  const notes = Array.isArray(first) ? first : [first];
  return Math.min(...notes.map((note) => SongMatcher.lengthToBeats(note.length, note.dotted)));
}

/** The first beat at or after `beat` congruent to `phase` modulo `interval`. */
function nextBeatInPhase(beat, phase, interval) {
  return phase + interval * Math.ceil((beat - phase) / interval - 1e-9);
}

class Creature extends Entity {
  constructor(position, data = {}) {
    super('creature', position, data);

    // Validate required data
    if (!data.song || !Array.isArray(data.song) || data.song.length === 0) {
      throw new Error('Creature requires a song array');
    }

    // Song data
    this.song = data.song;
    this.interval = data.interval || 8; // Quarter notes between song STARTS
    // The beats between its song starts as it sings: its interval, or — a
    // song as long as that or longer — the song itself, rounded up to a
    // whole beat (it sings back to back, on the beat). Its schedule keeps
    // to this grid: a song that ends late never pushes the next one later
    this.period = Math.max(
      this.interval,
      Math.ceil(SongMatcher.targetTimeline(this.song).totalBeats - 1e-9)
    );
    // How late (beats) a song may start and still be drawn back onto the
    // grid: its first note's length (any later and its notes would bunch)
    this._snapLimitBeats = firstElementBeats(this.song);
    this.audibleRange = data.audibleRange || 15; // World units
    this.absorbRange = this.audibleRange * ABSORB_RANGE_PERCENTAGE;

    // Physical properties
    this.size = data.size || DEFAULT_CREATURE_SIZE; // Radius in world units

    // Elevation tracking (derived from initial Y position)
    this.elevation = Math.round(this.position.y / ELEVATION_HEIGHT);

    // Movement properties
    this.maxSpeed = data.maxSpeed || DEFAULT_CREATURE_MAX_SPEED;
    this.velocity = { x: 0, z: 0 };
    this.forces = []; // Accumulated forces from sound sources

    // What the last full movement pass left (updateMovement's at-rest
    // shortcut); not valid until there has been one
    this._rest = { valid: false, x: 0, y: 0, z: 0, elevation: 0, grid: null };

    // A push under way (push): its step's candidate, and whether it is
    // pushing now (a chain never pushes back on its own links)
    this._pushAt = { x: 0, y: 0, z: 0 };
    this._pushing = false;

    // Track current note being sung (for harmony analysis)
    this.currentNote = null;

    // Own notes sounding right now, for the look: {midi, endBeat}
    // (musical-clock beats). Onset = the instrument's noteCallback; end =
    // onset beat + notated length, or the instrument stopping.
    this.soundingNotes = [];

    // Per-frame scratch for the look's harmony (reused — the look runs every
    // frame for every creature): own sounding MIDI notes then heard ones, and
    // the one heard-note visitor (bound once, not a closure per frame)
    this._chord = [];
    this._hearInto = null;
    this._hearVisitor = (note, sourcePosition, sourceSize, extraDistance = 0) => {
      if (extraDistance + getDistance(this.position, sourcePosition) > this.audibleRange) return;
      this._hearInto.push(midiOf(note.pitch));
    };
    // ...and the forces' visitor, likewise bound once (calculateForces runs
    // every physics pass)
    this._forceVisitor = this._addForceFromSource.bind(this);

    // Its voice (resound-sound's Theremin, a theremin with electric
    // crackle; core/creatureVoice): rolled for it once, or the one it had
    // before the pole took it (data.voice — toSpec)
    this.instrument = createCreatureVoice(this.id, data.voice);
    this.instrument.sourcePosition = this.position; // Set source position for listening

    // Set up note callback to emit to ListeningManager (for gates/fountains/creatures)
    this.instrument.noteCallback = (noteEvent) => {
      // Once the pole has it, nothing more of its song reaches anyone
      if (this.silenced) return;

      // Track current note for harmony analysis
      this.currentNote = noteEvent;

      // The look lights up (and flares) on every onset
      this.noteOn(noteEvent);

      // Sound carries as far as its source's audible range
      noteEvent.sourceRange = this.audibleRange;

      // Tag the emitting area so seam routing applies the doorway model
      noteEvent.sourceArea = this.area;

      // Emit to listening manager
      ListeningManager.emitNote(noteEvent);
    };

    // Singing timing (based on musical clock beats)
    // Initialize to next beat boundary to prevent drift
    const currentBeat = gameState.musicalClock?.getCurrentBeat() || 0;
    this.nextSingBeat = Math.ceil(currentBeat); // Next integer beat
    // A creature rebuilt (a pruned area, core/WorldMemory) keeps its old
    // schedule's phase (data.phase: its next sing beat modulo its period)
    const phase = typeof data.phase === 'number' ? data.phase : null;
    if (phase !== null) {
      this.nextSingBeat = nextBeatInPhase(currentBeat, phase, this.period);
    }
    // ...unless it was just let out: its first note sounds on the beat it
    // was released on, and its schedule starts again from there
    // (core/AbsorbManager). A beat a moment past (the late grace) sounds at
    // once, the rest of that song snapped back onto the grid (as every
    // song is: update)
    if (typeof data.firstSingBeat === 'number') {
      this.nextSingBeat = data.firstSingBeat;
    }

    // Can the pole reach it from the player? (active area, absorbRange, in
    // front, in sight: core/poleReach) — and how well (lower is better)
    this.isAbsorbable = false;
    this.reachScore = Infinity;

    // HELD by the pole (core/AbsorbManager): being drawn in, or not yet out
    // (data.dormant: a released creature pouring out of the tip). A held
    // creature feels no force, stays where it is and is out of the pole's
    // reach. One being drawn in is SILENCED too (hold): it sings nothing
    // more. One pouring out sings on its schedule — its first note on the
    // beat it was released on, out of the tip or not.
    this.held = !!data.dormant;
    this.silenced = false;

    // Fountains playing their song in our area (Fountain.activate): silent
    // while any is
    this.hushCount = 0;

    this.createMesh();

    // Register as listener for harmony-based movement
    ListeningManager.registerListener(this);

    // Its first song's notes are built ahead, like every later song's
    this.prepareNextSong();
  }

  createMesh() {
    this.look = new CreatureLook(this.size);
    this.mesh = this.look.object;
    this.placeMesh();
  }

  /**
   * Put the rendered creature over its physics position. The visual FLOATS
   * (CreatureLook adds the hover + bob); physics, collision and elevation
   * never see the offset. Every mesh placement goes through here.
   */
  placeMesh() {
    if (this.look) this.look.place(this.position);
  }

  update(deltaTime) {
    // Skip if no musical clock initialized
    if (!gameState.musicalClock) return;

    if (this.silenced) {
      // Being drawn into the pole: it only looks (the pole deforms it), out
      // of reach of a second absorb, singing nothing and going nowhere
      this.isAbsorbable = false;
      this.reachScore = Infinity;
      this.updateAbsorbState();
      this.updateLook(deltaTime);
      return;
    }

    const currentBeat = gameState.musicalClock.getCurrentBeat();

    // Time to sing? Every song starts on its beat (nextSingBeat, on the
    // period's grid): its first note on the first frame at or past it
    // (or, back to back, the frame its last song ends), the whole song
    // drawn back onto the grid by as much (sing: the first note cut short
    // by it, the rest earlier by it, the end on the grid), but never by
    // more than half the first note (it always keeps half its length).
    // Later than that (a stalled frame) it is still sung, every note — a
    // stall janks, it never drops a note — and drawn back by that half: a
    // back-to-back singer catches up over its next songs, one with a gap
    // is on the grid again at once.
    if (currentBeat >= this.nextSingBeat && !this.instrument.playbackState.isPlaying) {
      const lateBeats = currentBeat - this.nextSingBeat;
      this.sing(Math.min(lateBeats, this._snapLimitBeats / 2));
      this.nextSingBeat += this.period;
      if (this.nextSingBeat <= currentBeat) {
        this.nextSingBeat = nextBeatInPhase(currentBeat, this.nextSingBeat, this.period);
      }
    }

    // Distance to player: sound takes the SHORTEST path — direct within the
    // player's own area, and/or through a doorway: player->gate +
    // partner-gate->creature (+ leak while the door is closed), minimized
    // over the doors reaching this creature's area. An in-level teleport
    // door is a shortcut: a creature far across the map is right there
    // through the open doorway.
    const inActiveArea = !this.area || this.area === gameState.activeArea;
    const direct = inActiveArea ? getDistance(this.position, gameState.player.position) : Infinity;
    const viaDoors =
      gameState.world?.effectiveDistanceToPlayer(this.area, this.position) ?? Infinity;
    const distance = Math.min(direct, viaDoors);

    // Update volume based on distance (inverse square law)
    if (distance <= this.audibleRange) {
      const volume = getDistanceVolume(distance, this.audibleRange);
      this.instrument.updateVolume(this.hushCount > 0 ? 0 : volume);

      // Within the pole's reach? Absorbing takes real proximity, never a
      // doorway: a creature audible through a door (neighbor area OR an
      // in-level teleport) must be approached on its own side. And it must
      // be in front of the player, in sight (core/poleReach)
      this.reachScore =
        inActiveArea && direct <= this.absorbRange ? reachScore(this, direct) : Infinity;
      this.isAbsorbable = this.reachScore < Infinity;
    } else {
      // Too far - silence
      this.instrument.updateVolume(0);
      this.isAbsorbable = false;
      this.reachScore = Infinity;
    }
    // Still pouring out of the pole: not yet within its reach
    if (this.held) {
      this.isAbsorbable = false;
      this.reachScore = Infinity;
    }

    // Keep the absorbable list (key hint, R, the range badge) current
    this.updateAbsorbState();

    // Visual "now singing" cue (audio has no visual equivalent otherwise)
    this.updateLook(deltaTime);

    // Out of the pole only once the pole is back (wake): no physics before
    if (this.held) return;

    // Force-based movement: CREATURE_PHYSICS_PASSES full-deltaTime passes,
    // recomputing forces between passes (a source's pull changes as the
    // creature moves). The playtested feel is tuned to this exact cadence.
    for (let pass = 0; pass < CREATURE_PHYSICS_PASSES; pass += 1) {
      // Forces from nearby playing sources (continuous while harmonies exist)
      this.calculateForces();
      this.updateMovement(deltaTime);
    }
  }

  /**
   * A note of ours began (instrument noteCallback): remember when it ends in
   * musical-clock beats, and flare the look.
   * @param {{pitch:string, length:string, durationBeats?:number}} noteEvent -
   *   durationBeats: how long it sounds (the Theremin's: dots, and a tied
   *   note's whole run, included)
   */
  noteOn(noteEvent) {
    const beat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    const beats = Number.isFinite(noteEvent.durationBeats)
      ? noteEvent.durationBeats
      : SongMatcher.lengthToBeats(noteEvent.length);
    this.soundingNotes.push({
      midi: midiOf(noteEvent.pitch),
      endBeat: beat + beats,
    });
    if (this.look) this.look.noteOn();
  }

  /**
   * MIDI numbers of every OTHER note this creature can hear right now —
   * the harmony-force audibility rule exactly (forEachSoundSource: same
   * sources, doorway routing included, within the creature's OWN
   * audibleRange). No contact-distance cut: that is a force-stability rule,
   * not hearing.
   * @returns {number[]}
   */
  heardNotes() {
    return this._collectHeardNotes([]);
  }

  /** heardNotes, appended to `out` (no garbage on the per-frame path). */
  _collectHeardNotes(out) {
    this._hearInto = out;
    this.forEachSoundSource(this._hearVisitor);
    this._hearInto = null;
    return out;
  }

  /**
   * Ball-lightning look: lit while any of our notes sounds (flaring on each
   * onset), a bubble when silent, coloured by the harmony around us
   * (Messiaen — core/messiaenColour). Visual only. Runs every frame for
   * every creature, so it reuses its arrays instead of allocating.
   */
  updateLook(deltaTime) {
    if (!this.look) return;

    // Drop notes that have ended (musical clock), or all of them once the
    // instrument has stopped (song over, stop, dispose) — filtered in place
    const notes = this.soundingNotes;
    if (!this.instrument.playbackState.isPlaying) {
      notes.length = 0;
    } else if (notes.length > 0) {
      const beat = gameState.musicalClock.getCurrentBeat();
      let kept = 0;
      for (let i = 0; i < notes.length; i += 1) {
        if (beat < notes[i].endBeat + NOTE_END_GRACE_BEATS) {
          notes[kept] = notes[i];
          kept += 1;
        }
      }
      notes.length = kept;
    }

    const sounding = notes.length > 0;
    let harmony = null;
    let luminosity = null; // silent: the look keeps its last
    if (sounding) {
      // Own notes first, then heard: the order messiaenColour ranks
      // reflections in (memoized — the same harmony is a cache hit)
      const chord = this._chord;
      chord.length = 0;
      for (let i = 0; i < notes.length; i += 1) chord.push(notes[i].midi);
      this._collectHeardNotes(chord);
      harmony = messiaenColourCached(chord);
      luminosity = registerLuminosity(chord);
    }
    this.look.update(deltaTime, sounding, harmony, luminosity);
  }

  /**
   * Creature sings its song
   * @param {number} [lateBeats] - how far past its beat this starts: the
   *   whole song is drawn back by as much, onto the grid (a release's late
   *   grace, a frame, the last song's timers): its first note sounds at
   *   once for what is left of it, the rest on their beats, and the song
   *   ENDS on the grid — so the next one, back to back, starts on its beat
   *   however few notes there are to draw back (a one-note song has none
   *   after its first). resound-sound's play(): an overdue element.
   */
  sing(lateBeats = 0) {
    if (!gameState.musicalClock) return;
    const clock = gameState.musicalClock;
    const lateMs = lateBeats > 0 ? clock.beatsToMs(lateBeats) : 0;
    const snap = (element) => {
      if (Array.isArray(element)) return element.map((note) => ({ ...note, offset: -lateMs }));
      return { ...element, offset: -lateMs };
    };

    this.instrument
      .play({
        data: lateMs > 0 ? this.song.map(snap) : this.song,
        tempo: clock.tempo,
        basis: 4,
      })
      // Over (or stopped): the next song's notes can be built
      .then(() => this.prepareNextSong());
  }

  /**
   * Have the next song's notes built before it starts (core/AudioPrewarm),
   * so the frame it starts in only schedules them: a world's creatures share
   * their onsets, and The Star's start 10-11 notes in one frame.
   */
  prepareNextSong() {
    const clock = gameState.musicalClock;
    if (!clock) return;
    const beats = Math.max(0, this.nextSingBeat - clock.getCurrentBeat());
    AudioPrewarm.prepareSong(this.instrument, this.song, clock.beatsToMs(beats), clock.tempo);
  }

  /**
   * Stop current song (if playing)
   */
  stopSong() {
    if (this.instrument) {
      this.instrument.stop();
    }
  }

  /** Keep gameState.absorb.inRange in step with isAbsorbable. */
  updateAbsorbState() {
    const { inRange } = gameState.absorb;
    const index = inRange.indexOf(this);
    if (this.isAbsorbable) {
      if (index === -1) inRange.push(this);
    } else if (index !== -1) {
      inRange.splice(index, 1);
    }
  }

  /**
   * Everything needed to build this creature again, identically, somewhere
   * else (a slot of the tape holds one; core/WorldMemory keeps one per
   * released creature): its song and timing, range, body, speed, its VOICE
   * (the timbre its instrument rolled), and the PHASE of its schedule (its
   * next sing beat modulo its period), so a rebuilt creature sings on its
   * old beat.
   * @returns {object} data for `new Creature(position, spec)`
   */
  toSpec() {
    const { interval, period } = this;
    return {
      song: this.song,
      interval,
      audibleRange: this.audibleRange,
      size: this.size,
      maxSpeed: this.maxSpeed,
      voice: this.instrument.getVoice(),
      phase: ((this.nextSingBeat % period) + period) % period,
    };
  }

  /**
   * What it has become, for core/WorldMemory (its area is being pruned):
   * its spec (toSpec: song, voice, the phase it sings on...), where it
   * stands, its layer and its drift. A creature is BUILT from this
   * (`new Creature(state.position, state.spec)`, then restoreState).
   * @returns {{spec: object, position: object, elevation: number, velocity: object}}
   */
  saveState() {
    return {
      spec: this.toSpec(),
      position: { ...this.position },
      elevation: this.elevation,
      velocity: { ...this.velocity },
    };
  }

  /**
   * Built again from saveState: back on its layer (a ramp's in-between
   * layer included) and drifting as it was. Its first movement pass
   * re-floors it.
   * @param {{elevation: number, velocity: object}} state
   */
  restoreState(state) {
    if (typeof state.elevation === 'number') this.elevation = state.elevation;
    if (state.velocity) {
      this.velocity.x = state.velocity.x || 0;
      this.velocity.z = state.velocity.z || 0;
    }
  }

  /**
   * The pole has it (core/AbsorbManager): it stops singing NOW — the note
   * sounding fades, nothing more of its song is heard by any gate — and
   * stops moving. Its area removes it once the pole has drawn it in.
   */
  hold() {
    if (this.silenced) return;
    this.held = true;
    this.silenced = true;
    if (this.instrument) this.instrument.dispose();
    this.currentNote = null;
    this.soundingNotes.length = 0;
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.forces.length = 0;
    this.isAbsorbable = false;
    this.reachScore = Infinity;
    this.updateAbsorbState();
  }

  /**
   * Out of the pole (a released creature, built dormant): it comes alive —
   * physics, and within the pole's reach. Its singing already keeps the
   * schedule its release started (data.firstSingBeat).
   */
  wake() {
    if (!this.held || this.silenced) return;
    this.held = false;
  }

  /**
   * Calculate forces from all nearby playing sources
   * Called every frame to continuously apply forces while harmonies exist
   */
  calculateForces() {
    // Clear forces from previous frame (in place: this runs every physics
    // pass for every creature)
    this.forces.length = 0;

    // Only react if we're currently singing
    if (!this.currentNote || !this.instrument.playbackState.isPlaying) {
      return;
    }

    this.forEachSoundSource(this._forceVisitor);
  }

  /**
   * Add the force one source puts on us (calculateForces' visitor, bound
   * once as this._forceVisitor). For a source in ANOTHER area,
   * sourcePosition is the doorway on OUR side (the pull/push aims at the
   * door — sound comes through it) and extraDistance carries the
   * source->partner-gate leg (+ closed-door leak) for the range check.
   */
  _addForceFromSource(sourceNote, sourcePosition, sourceSize, extraDistance = 0) {
    // Check if within audible range
    const distance = extraDistance + getDistance(this.position, sourcePosition);
    if (distance > this.audibleRange) return;

    // Skip if too close (prevents numerical instability and represents physical contact)
    const minDistance = this.size + sourceSize;
    if (distance < minDistance) return;

    // Calculate harmony: HarmonyAnalyzer.calculateInterval's octave-reduced
    // interval, from memoized MIDI numbers (it re-parses both pitch strings
    // per call, and this runs per heard source per pass)
    const interval = Math.abs(midiOf(this.currentNote.pitch) - midiOf(sourceNote.pitch)) % 12;
    const harmony = HarmonyAnalyzer.classifyInterval(interval);

    // Add force based on harmony
    if (harmony === 'consonant') {
      // Attraction force toward the sound source
      const directionX = sourcePosition.x - this.position.x;
      const directionZ = sourcePosition.z - this.position.z;
      const magnitude = Math.sqrt(directionX ** 2 + directionZ ** 2);

      if (magnitude > 0) {
        this.forces.push({
          x: (directionX / magnitude) * ATTRACTION_FORCE_STRENGTH,
          z: (directionZ / magnitude) * ATTRACTION_FORCE_STRENGTH,
        });
      }
    } else if (harmony === 'dissonant') {
      // Repulsion force away from the sound source
      const directionX = this.position.x - sourcePosition.x;
      const directionZ = this.position.z - sourcePosition.z;
      const magnitude = Math.sqrt(directionX ** 2 + directionZ ** 2);

      if (magnitude > 0) {
        this.forces.push({
          x: (directionX / magnitude) * REPULSION_FORCE_STRENGTH,
          z: (directionZ / magnitude) * REPULSION_FORCE_STRENGTH,
        });
      }
    }
    // 'perfect' = no force added
  }

  /**
   * Visit every OTHER sound source sounding right now, as it reaches this
   * creature — the ONE source model shared by harmony forces and the look's
   * colour. Range is NOT checked here (callers apply this.audibleRange).
   * visit(note, sourcePosition, sourceSize, extraDistance): for a source in
   * ANOTHER area, sourcePosition is the doorway on OUR side (sound comes
   * through it) and extraDistance carries the source->partner-gate leg
   * (+ closed-door leak); same-area sources pass no extraDistance.
   * @param {function} visit
   */
  forEachSoundSource(visit) {
    // Check our own area's entities for active sound sources — only those
    // that can sound at all, in list order (an indexed loop: this runs
    // several times per frame per singing creature)
    const localEntities = soundCapable(this.area ? this.area.entities : gameState.entities);
    for (let i = 0; i < localEntities.length; i += 1) {
      const entity = localEntities[i];
      // Skip self; skip anything without a playing instrument and a current
      // note. Use the entity's size if available, otherwise the default.
      if (
        entity.id !== this.id &&
        entity.instrument &&
        entity.instrument.playbackState.isPlaying &&
        entity.currentNote
      ) {
        visit(entity.currentNote, entity.position, entity.size || DEFAULT_CREATURE_SIZE);
      }
    }

    // Sources sounding in ADJACENT areas pull/push through the doorway: the
    // force aims at the door on our side, and the far-side leg (+ leak while
    // closed) attenuates eligibility via extraDistance.
    if (this.area && gameState.world) {
      for (const seamSource of gameState.world.seamSourcesFor(this.area)) {
        visit(seamSource.note, seamSource.doorPosition, seamSource.size, seamSource.extraDistance);
      }
    }
  }

  /**
   * Update creature movement based on accumulated forces
   * @param {number} deltaTime - Time elapsed in seconds
   */
  updateMovement(deltaTime) {
    const elevationGrid = this.area ? this.area.elevationGrid : gameState.elevationGrid;

    // At rest, a pass changes nothing: with no force and no velocity the
    // move is zero, so collision can only zero a velocity that is already
    // zero, and the floor height and layer it re-derives at an unchanged spot
    // are exactly the ones the last pass derived there (a fixed point). So
    // skip the collision and floor work and keep only the writes (see
    // _isAtRest for "unchanged"). Every creature rests until something first
    // moves it, and again once its coast is spent (see the end of the pass).
    if (this._isAtRest(elevationGrid)) {
      // A full pass leaves +0 even from a -0
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.placeMesh();
      this.instrument.sourcePosition = this.position;
      return;
    }

    // Sum all forces (in order from zero, as a reduce would)
    let totalForceX = 0;
    let totalForceZ = 0;
    for (let i = 0; i < this.forces.length; i += 1) {
      totalForceX += this.forces[i].x;
      totalForceZ += this.forces[i].z;
    }

    // Apply force to velocity
    this.velocity.x += totalForceX * deltaTime;
    this.velocity.z += totalForceZ * deltaTime;

    // Apply deceleration
    this.velocity.x *= CREATURE_DECELERATION;
    this.velocity.z *= CREATURE_DECELERATION;

    // Clamp to max speed
    const speed = Math.sqrt(this.velocity.x ** 2 + this.velocity.z ** 2);
    if (speed > this.maxSpeed) {
      const scale = this.maxSpeed / speed;
      this.velocity.x *= scale;
      this.velocity.z *= scale;
    }

    // Calculate new position
    const newX = this.position.x + this.velocity.x * deltaTime;
    const newZ = this.position.z + this.velocity.z * deltaTime;

    const resolved = this._moveTo(newX, newZ, elevationGrid, null);
    if (resolved.blockedX) this.velocity.x = 0;
    if (resolved.blockedZ) this.velocity.z = 0;

    // A spent coast stops: the decay alone never reaches 0, and a creature
    // still drifting by 1e-300 units can never rest (CREATURE_REST_VELOCITY)
    if (Math.abs(this.velocity.x) < CREATURE_REST_VELOCITY) this.velocity.x = 0;
    if (Math.abs(this.velocity.z) < CREATURE_REST_VELOCITY) this.velocity.z = 0;

    this._rememberRest(elevationGrid);

    // Forces are cleared at the start of calculateForces(), not here
  }

  /**
   * Move toward (newX, newZ) under the creature's collision rules — the ONE
   * path its own drift and a push share: elevation-aware, axis-separated
   * collision response (wall/cliff sliding: a creature driven into a
   * surface at an angle slides ALONG it instead of stopping dead; see
   * core/SlideResolver), then re-floored on its own layer (walk-under
   * cells) with its mesh and sound source following. Collision is strictly
   * area-local: it moves against ITS OWN area's grid and entities (a
   * neighbor's walls can never block it).
   * @param {number} newX
   * @param {number} newZ
   * @param {?ElevationGrid} elevationGrid - its area's grid
   * @param {?Object} rules - a push's extra rules (CollisionDetector), or null
   * @returns {{x:number,z:number,blockedX:boolean,blockedZ:boolean}}
   */
  _moveTo(newX, newZ, elevationGrid, rules) {
    const resolved = resolveSlide(
      { x: this.position.x, z: this.position.z },
      { x: newX, z: newZ },
      {
        radius: this.size,
        ignoreId: this.id,
        priorLevel: this.elevation,
        grid: elevationGrid || null,
        y: this.position.y,
        area: this.area || null,
        rules,
      }
    );
    this.position.x = resolved.x;
    this.position.z = resolved.z;

    // Update Y position and elevation from elevation grid (stay on our own
    // layer in cells walkable at several levels)
    if (elevationGrid) {
      this.position.y = getFloorY(this.position.x, this.position.z, elevationGrid, this.elevation);
      const currentGrid = elevationGrid.worldToGrid(this.position.x, this.position.z);
      this.elevation = getEffectiveElevation(
        this.position.x,
        this.position.z,
        currentGrid,
        elevationGrid,
        this.elevation
      );
    }

    // Update mesh position (the visual floats above this — see placeMesh)
    this.placeMesh();

    // Update instrument source position for audio
    this.instrument.sourcePosition = this.position;
    return resolved;
  }

  /**
   * The player walks into it, or a creature pushed into it pushes it on
   * (core/CreaturePush): moved by (dx, dz) under its OWN collision rules
   * (walls, gates open or closed, cliffs, fountains, other creatures:
   * _moveTo, sliding included), with the player's body left out (the
   * pusher moves on after it). Before each step it pushes on the creatures
   * in its way (pushAhead: chain pushes), so it goes as far as they give
   * way. Kinematic: its velocity (a song's drift) is untouched.
   * Substepped (PUSH_MAX_STEP) so a long push can never carry it through a
   * wall. A creature the pole holds (being drawn in, or pouring out) is
   * still, and so is one already pushing further down this chain.
   * @param {number} dx
   * @param {number} dz
   * @returns {boolean} whether it moved at all
   */
  push(dx, dz) {
    if (this.held || this.silenced || this._pushing) return false;
    const length = Math.hypot(dx, dz);
    if (length === 0) return false;
    const elevationGrid = this.area ? this.area.elevationGrid : gameState.elevationGrid;
    const steps = Math.ceil(length / PUSH_MAX_STEP);
    const stepX = dx / steps;
    const stepZ = dz / steps;
    const at = this._pushAt;
    let moved = false;
    this._pushing = true;
    try {
      for (let i = 0; i < steps; i += 1) {
        at.x = this.position.x + stepX;
        at.z = this.position.z + stepZ;
        // The floor its collision pass would read the candidate at
        // (SlideResolver canMoveTo), so the ones ahead are on its layer
        at.y = elevationGrid
          ? getFloorY(at.x, at.z, elevationGrid, this.elevation)
          : this.position.y;
        pushAhead(this, at, dx / length, dz / length, length / steps);
        const resolved = this._moveTo(at.x, at.z, elevationGrid, PUSH_RULES);
        if (resolved.blockedX && resolved.blockedZ) break;
        moved = true;
      }
    } finally {
      this._pushing = false;
    }
    this._rememberRest(elevationGrid);
    return moved;
  }

  /**
   * Would a movement pass now change nothing? True with no force, no
   * velocity, and the position, floor height, layer and grid all EXACTLY
   * (bit for bit) as the last full pass left them — so anything else that
   * moved or re-layered the creature since (a teleport, a test) gets a full
   * pass that re-floors it.
   * @param {?ElevationGrid} elevationGrid - the grid this pass would use
   * @returns {boolean}
   */
  _isAtRest(elevationGrid) {
    const rest = this._rest;
    return (
      rest.valid &&
      this.forces.length === 0 &&
      this.velocity.x === 0 &&
      this.velocity.z === 0 &&
      Object.is(this.position.x, rest.x) &&
      Object.is(this.position.z, rest.z) &&
      Object.is(this.position.y, rest.y) &&
      Object.is(this.elevation, rest.elevation) &&
      elevationGrid === rest.grid
    );
  }

  /** Record what this full movement pass left, for _isAtRest. */
  _rememberRest(elevationGrid) {
    const rest = this._rest;
    const { x, y, z } = this.position;
    // A -0 coordinate is the one thing a zero move can still rewrite (to
    // +0, whenever nothing blocks it), so it never counts as rest
    rest.valid = !Object.is(x, -0) && !Object.is(z, -0);
    rest.x = x;
    rest.y = y;
    rest.z = z;
    rest.elevation = this.elevation;
    rest.grid = elevationGrid;
  }

  dispose() {
    // Fade out what it is singing, sing nothing more (a stop() would let one
    // more note of a song in progress out), and free the voices it built
    if (this.instrument) {
      this.instrument.dispose();
    }

    // Out of the pole's reach for good
    const index = gameState.absorb.inRange.indexOf(this);
    if (index !== -1) gameState.absorb.inRange.splice(index, 1);

    // Unregister from listening manager
    ListeningManager.unregisterListener(this);

    // The look's geometry and materials are shared (userData.shared), so
    // Entity.dispose skips them; this only unhooks its uniform binding
    if (this.look) this.look.dispose();
    super.dispose();
  }
}

export default Creature;
