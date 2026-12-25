import { worldNow, worldTempo, PULSE_ON, E25_ON } from 'core/worldTime';
import AudioPrewarm from 'core/AudioPrewarm';
import WorldMemory from 'core/WorldMemory';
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
  RELEASE_LATE_GRACE_BEATS,
} from 'core/constants';
import { getFloorY, getEffectiveElevation } from 'core/ElevationMovement';
import Entity from 'entities/Entity';
import CreatureLook from 'entities/CreatureLook';
import { createCreatureVoice } from 'core/creatureVoice';
import { pushAhead } from 'core/CreaturePush';
import isSoundingSource from 'core/sounding';

// E17 stand-in for the held line until resound-sound has Theremin.hold():
// this many tied whole notes, struck again when they run out (sound only:
// a drone's note events go to no one; _updateDrone reports it on the bar)
// E6 PROTOTYPE knob (round 20): E6=0 = today's (forces through a song's rests)
const E6_ON = !(typeof process !== 'undefined' && process.env && process.env.E6 === '0');
// round 24 prototype knob: RELEASE_GRACE=0 = a release's first drift into an open field hushes (round 23)
const RELEASE_GRACE_OFF =
  typeof process !== 'undefined' && process.env && process.env.RELEASE_GRACE === '0';
const DRONE_HOLD_WHOLES = 64;
// round 25 knob (comparisons only): E25R24=1 = a hush only fades what sounds (stopAll): the song's
// loop goes on and its later notes still reach the gates (round 24's code)
const HUSH_R24 = typeof process !== 'undefined' && process.env && process.env.E25R24 === '1';

/**
 * E17: the first world bar line a drone constructed at `beat` is reported
 * on: the bar line just past if `beat` is within RELEASE_LATE_GRACE_BEATS
 * of it (as a released creature's beat: core/AbsorbManager releaseBeatFor),
 * else the next one. A level built at beat 0 reports at 0.
 */
export function droneFirstBar(beat) {
  const bar = Math.floor(beat / 4 + 1e-9) * 4;
  return beat - bar < RELEASE_LATE_GRACE_BEATS ? bar : bar + 4;
}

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
    // E25 (round 23): the beat it was placed in the world (built, rebuilt; wake() for a release)
    this._e25PlacedBeat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;

    // Validate required data
    if (!data.song || !Array.isArray(data.song) || data.song.length === 0) {
      throw new Error('Creature requires a song array');
    }

    // Song data
    this.song = data.song;
    // E17: a DRONE holds one pitch from the moment it exists until taken;
    // its interval, phase and firstSingBeat are ignored (period 4)
    this.drone = Boolean(data.drone);
    this.interval = this.drone ? 4 : data.interval || 8; // Quarter notes between song STARTS
    // The beats between its song starts as it sings: its interval, or — a
    // song as long as that or longer — the song itself, rounded up to a
    // whole beat (it sings back to back, on the beat). Its schedule keeps
    // to this grid: a song that ends late never pushes the next one later
    this.period = this.drone
      ? 4
      : Math.max(this.interval, Math.ceil(SongMatcher.targetTimeline(this.song).totalBeats - 1e-9));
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
    // E3 (round 24 prototype): explicit, so `maxSpeed: 0` = heavy (never moved by forces; pushes still move it, R4)
    this.maxSpeed = data.maxSpeed ?? DEFAULT_CREATURE_MAX_SPEED;
    // E3 (round 17): an ANCHORED creature is part of its room: no force moves
    // it, no push moves it (it blocks the player like a wall), and the pole
    // never takes it (it bounces off, AbsorbManager)
    this.anchored = Boolean(data.anchored);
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
      // E25 (round 25): nor once hushed (a straggler the stopped loop still plays reports nothing)
      if (this.hushed && !HUSH_R24) return;
      // E17: a drone's held line is sound only (_updateDrone reports it)
      if (this.drone) return;

      // E24 (round 20): stamped in world ms (the pulse's time axis, core/worldTime)
      if (PULSE_ON && gameState.musicalClock && Number.isFinite(noteEvent.timestamp)) {
        const past = Math.max(0, Date.now() - noteEvent.timestamp);
        // eslint-disable-next-line no-param-reassign
        noteEvent.timestamp = worldNow() - (past * gameState.musicalClock.tempo) / worldTempo();
      }
      // Track current note for harmony analysis
      this.currentNote = noteEvent;

      // The look lights up (and flares) on every onset
      this.noteOn(noteEvent);

      // E14 (round 25): an ambient voice's notes reach no listener (no gate, fountain or door)
      if (this.ambient) return;

      // Sound carries as far as its source's audible range
      noteEvent.sourceRange = this.audibleRange;

      // Tag the emitting area so seam routing applies the doorway model
      noteEvent.sourceArea = this.area;
      // E23 (round 19): the creature itself (gates count it by the side it is on)
      noteEvent.sourceEntity = this;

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
      // E25 (round 24): the release's grace runs to the end of the song it sings first
      this._e25ReleaseSing = data.firstSingBeat;
    }
    // E17: sounding from this frame (its currentNote never changes until it
    // is taken: no restrike, no gap); reported to timed gates on every world
    // bar line from droneFirstBar
    if (this.drone) {
      const first = this.song.flat().find((n) => n && n.pitch);
      this.dronePitch = first ? first.pitch : null;
      this.currentNote = { pitch: this.dronePitch, length: '1/1', drone: true };
      this.nextSingBeat = droneFirstBar(currentBeat);
      this._droneLineStarted = false;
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

    // E14 (round 25): an AMBIENT voice sings for the player only: no gate or fountain hears it by
    // any path, it is no force source and feels none, the pole cannot take it and it is no body
    // (no collision, no push, it blocks no release). `ambientAfter` (a gate id of its own area, or
    // {puzzleId, gateId}): hidden and silent until that gate has first opened (WorldMemory keeps
    // every first opening of the world), then it sings from its next period start on its phase
    this.ambient = Boolean(data.ambient);
    this.ambientAfter = this.ambient && data.ambientAfter ? data.ambientAfter : null;
    this.ambientWaiting = this.ambientAfter !== null;
    this._ambientPhase = typeof data.phase === 'number' ? data.phase : 0;
    // its first song after the trigger starts on the next beat on its phase modulo `ambientLock`
    // (beats; default its period): 4 = the next world bar, 6 = the next canon cycle
    this._ambientLock = data.ambientLock > 0 ? data.ambientLock : this.period;

    this.createMesh();
    if (this.ambientWaiting && this.mesh) this.mesh.visible = false;

    // Register as listener for harmony-based movement
    ListeningManager.registerListener(this);

    // Its first song's notes are built ahead, like every later song's (an ambient voice still
    // waiting for its gate builds nothing yet)
    if (!this.ambientWaiting) this.prepareNextSong();
  }

  /** E14 (round 25): has the gate an ambient voice waits for opened (ever, in this world)? */
  ambientTriggerOpen() {
    const t = this.ambientAfter;
    if (!t) return true;
    const puzzleId = typeof t === 'string' ? this.area && this.area.id : t.puzzleId;
    const gateId = typeof t === 'string' ? t : t.gateId;
    if (!puzzleId || !gateId) return false;
    if (WorldMemory.hasOpened(puzzleId, gateId)) return true;
    // a face open from the start (alwaysOpen) never calls open(): read the loaded gate
    const areas = gameState.world && gameState.world._areas;
    const area = areas && areas.get ? areas.get(puzzleId) : null;
    const gate =
      area && area.entityManager
        ? area.entityManager.getByType('gate').find((g) => g.gateId === gateId)
        : null;
    return Boolean(gate && gate.isOpen);
  }

  /**
   * E14 (round 25): an ambient voice's frame before the singing: while it waits it is hidden,
   * silent and out of reach (returns true: nothing more this frame); the frame its gate is first
   * seen open it shows and is scheduled from its next period start on its phase (a drone: the
   * next bar line).
   */
  _ambientWaits() {
    if (!this.ambientWaiting) return false;
    if (!this.ambientTriggerOpen()) {
      this.isAbsorbable = false;
      this.reachScore = Infinity;
      this.updateAbsorbState();
      if (this.mesh) this.mesh.visible = false;
      return true;
    }
    this.ambientWaiting = false;
    const beat = gameState.musicalClock.getCurrentBeat();
    this.nextSingBeat = this.drone
      ? droneFirstBar(beat)
      : nextBeatInPhase(beat, this._ambientPhase % this._ambientLock, this._ambientLock);
    if (this.mesh) this.mesh.visible = true;
    if (!this.drone) this.prepareNextSong();
    return false;
  }

  /** E17: sounding now? A drone: from creation/release until taken. */
  isSounding() {
    if (this.hushed) return false; // E25 (round 20)
    if (this.drone) return !this.silenced && Boolean(this.dronePitch);
    if (!this.currentNote || !this.instrument.playbackState.isPlaying) return false;
    // E6 (round 20, a fix): only while that note actually sounds, not through the rest after it
    // (side agent A's rule: one of its recorded notes not yet past its end + 0.08 beat)
    if (E6_ON && gameState.musicalClock) {
      const beat = gameState.musicalClock.getCurrentBeat();
      return this.soundingNotes.some((n) => n.endBeat + 0.08 > beat);
    }
    return true;
  }

  /**
   * E17: a drone's frame. Its held line kept going (the stand-in restrikes
   * it when its tied run ends), and on each world bar line it passes, one
   * whole note reported to the listeners, stamped at the bar line: the only
   * thing timed gates hear of it. A stall past several bar lines reports
   * the latest only.
   * @param {number} currentBeat
   */
  _updateDrone(currentBeat) {
    if (!this.dronePitch) return;
    if (!this._droneLineStarted || !this.instrument.playbackState.isPlaying) {
      this._droneLineStarted = true;
      const run = [];
      for (let i = 0; i < DRONE_HOLD_WHOLES; i += 1) {
        let tie = 'continue';
        if (i === 0) tie = 'start';
        else if (i === DRONE_HOLD_WHOLES - 1) tie = 'stop';
        run.push({ pitch: this.dronePitch, length: '1/1', tie });
      }
      this.instrument.play({ data: run, tempo: gameState.musicalClock.tempo, basis: 4 });
    }
    if (currentBeat < this.nextSingBeat) return;
    const barBeat = Math.max(this.nextSingBeat, Math.floor(currentBeat / 4 + 1e-9) * 4);
    this.nextSingBeat = barBeat + 4;
    if (this.ambient) return; // E14 (round 25): reported to no one
    ListeningManager.emitNote({
      pitch: this.dronePitch,
      length: '1/1',
      durationBeats: 4,
      timestamp: worldNow() - (Math.max(0, currentBeat - barBeat) * 60000) / worldTempo(),
      source: this.instrument.id,
      sourcePosition: this.position,
      sourceRange: this.audibleRange,
      sourceArea: this.area,
      sourceEntity: this, // E23 (round 19)
      drone: true,
    });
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
    // E14 (round 25): an ambient voice waiting for its gate does nothing
    if (this.ambient && this._ambientWaits()) return;

    if (this.silenced) {
      // Being drawn into the pole: it only looks (the pole deforms it), out
      // of reach of a second absorb, singing nothing and going nowhere
      this.isAbsorbable = false;
      this.reachScore = Infinity;
      this.updateAbsorbState();
      this.updateLook(deltaTime);
      return;
    }

    // E25 (round 20): HUSHED (it drifted toward a solved gate's ear): silent and still until the
    // pole takes it (a release builds a new creature from its spec: singing again)
    if (this.hushed) {
      this.currentNote = null;
      this.soundingNotes.length = 0;
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.forces.length = 0;
      // round 22 (fault 10.3): its reach is re-derived like any creature's (it used to keep its
      // last flag: a creature hushed out of reach could never be taken, one hushed in reach stayed
      // takeable from anywhere, even another area)
      const inActive = !this.area || this.area === gameState.activeArea;
      const d = inActive ? getDistance(this.position, gameState.player.position) : Infinity;
      this._deriveReach(inActive, d);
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
    if (this.drone) {
      this._updateDrone(currentBeat);
    } else if (
      currentBeat >= this.nextSingBeat &&
      this.instrument.playbackState.isPlaying &&
      (typeof process !== 'undefined' && process.env && process.env.E24SONG) !== '0' &&
      this._songTempo &&
      gameState.musicalClock.tempo > this._songTempo * 1.0005
    ) {
      // R21 STUDY C PROTOTYPE (E24SONG=1): a song laid out at a slower pulse that is still
      // sounding when its successor is due (the pulse rose while it sang) is cut off there, so
      // the next song starts on its beat (only the tail of its last note is lost)
      this.instrument.stop();
      this.__e24Cuts = (this.__e24Cuts || 0) + 1;
    }
    if (this.drone) {
      // (handled above)
    } else if (currentBeat >= this.nextSingBeat && !this.instrument.playbackState.isPlaying) {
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
      this._deriveReach(inActiveArea, direct);
    } else {
      // Too far - silence
      this.instrument.updateVolume(0);
      this._deriveReach(false, Infinity);
    }

    // Keep the absorbable list (key hint, R, the range badge) current
    this.updateAbsorbState();

    // Visual "now singing" cue (audio has no visual equivalent otherwise)
    this.updateLook(deltaTime);

    // Out of the pole only once the pole is back (wake): no physics before; an ambient voice
    // (E14) feels no force and never moves
    if (this.held || this.ambient) return;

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
    if (this.drone) {
      // E17: lit while it sounds, no per-bar flare (its one note never ends)
      if (notes.length === 0 && this.isSounding()) {
        notes.push({ midi: midiOf(this.dronePitch), endBeat: Infinity });
      }
    } else if (!this.instrument.playbackState.isPlaying) {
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
    if (this.hushed) {
      // round 24: a hushed creature shows its OWN colour (its song's pitches alone: never the white
      // of a creature that has not sung, and the same after a rebuild)
      harmony = this.ownHarmony();
      luminosity = this._ownLum;
    } else if (sounding) {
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

    this._songTempo = clock.tempo;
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
    if (!clock || this.drone) return;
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

  /**
   * Within the pole's reach? (round 22: one rule for a singing and a hushed creature)
   * Absorbing takes real proximity, never a doorway, in front of the player, in sight
   * (core/poleReach); never anchored (E3: its would-be score kept for the bounce), never while
   * still pouring out of the pole (held).
   */
  _deriveReach(inActiveArea, direct) {
    this.reachScore =
      inActiveArea && direct <= this.absorbRange ? reachScore(this, direct) : Infinity;
    this.anchoredScore = this.anchored ? this.reachScore : Infinity;
    // E14 (round 25): the pole never takes an ambient voice
    if (this.anchored || this.held || this.ambient) this.reachScore = Infinity;
    this.isAbsorbable = this.reachScore < Infinity;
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
   * Round 24: the Messiaen colour of its own song alone (every pitch it sings, in order) and that
   * song's register lightness: what a hushed creature shows. Memoized (the song never changes).
   * @returns {object} messiaenColour's answer
   */
  ownHarmony() {
    if (!this._ownHarmony) {
      const midis = [];
      const walk = (n) => {
        if (Array.isArray(n)) n.forEach(walk);
        else if (n && n.pitch) midis.push(midiOf(n.pitch));
      };
      walk(this.song);
      this._ownHarmony = messiaenColourCached(midis);
      this._ownLum = registerLuminosity(midis);
    }
    return this._ownHarmony;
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
    const spec = {
      song: this.song,
      interval,
      audibleRange: this.audibleRange,
      size: this.size,
      maxSpeed: this.maxSpeed,
      voice: this.instrument.getVoice(),
      // E14 (round 25): an ambient voice still waiting keeps the phase it was written with
      phase: this.ambientWaiting
        ? this._ambientPhase
        : ((this.nextSingBeat % period) + period) % period,
    };
    if (this.drone) {
      spec.drone = true;
      delete spec.phase;
    }
    if (this.anchored) spec.anchored = true;
    return spec;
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
      // E25 (round 20)
      frozenBy: this._frozenBy ? [...this._frozenBy] : [],
      hushed: Boolean(this.hushed),
      // E14 (round 25): an ambient voice already singing comes back singing on its phase
      ambientTriggered: Boolean(this.ambient && !this.ambientWaiting),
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
    if (Array.isArray(state.frozenBy) && state.frozenBy.length)
      this._frozenBy = new Set(state.frozenBy);
    if (state.hushed) this.hush(null, true);
    if (state.ambientTriggered && this.ambientWaiting) {
      // E14 (round 25): rebuilt singing, on the phase its spec kept (not re-triggered from its lock)
      this.ambientWaiting = false;
      if (this.mesh) this.mesh.visible = true;
      if (!this.drone) this.prepareNextSong();
    }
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
    // E25 (round 23): placed in the world now: no gate's watch hushes it this frame
    this._e25PlacedBeat = gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : 0;
    // E25 (round 24): A RELEASE IS NOT A DRIFT. Until the song it sings first after the release has
    // ended (its first sing beat + that song's length; a drone: its first bar), a drift into an
    // open gate's field is no entry: no watch and no drift hushes it, and at the grace's end it is
    // simply where it is (inside a field: already there, never hushed for it). A push still hushes.
    if (E25_ON && !RELEASE_GRACE_OFF && typeof this._e25ReleaseSing === 'number') {
      const length = this.drone ? 4 : SongMatcher.targetTimeline(this.song).totalBeats;
      const first = this.drone
        ? Math.max(this._e25ReleaseSing, this._e25PlacedBeat)
        : this._e25ReleaseSing;
      this._e25GraceUntil = first + length;
      this._e25PlacedBeat = Math.max(this._e25PlacedBeat, this._e25GraceUntil);
      this._e25ReleaseSing = null;
    }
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
    if (!this.isSounding()) {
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
      if (entity.id !== this.id && entity.instrument && isSoundingSource(entity)) {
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
    // E25 (round 20): a key of an open gate is FROZEN: no force moves it (the player's push still does)
    if (E25_ON && this._frozenBy && this._frozenBy.size > 0) {
      this.forces.length = 0;
      this.velocity.x = 0;
      this.velocity.z = 0;
    }
    // E25: where it stood before this pass (a drift toward a solved gate's ear is undone and hushes it)
    const e25From = E25_ON
      ? { x: this.position.x, y: this.position.y, z: this.position.z, elevation: this.elevation }
      : null;
    try {
      this._updateMovementInner(deltaTime, elevationGrid);
    } finally {
      if (e25From) this._e25AfterMove(e25From, true);
    }
  }

  /** E25 (round 20): a move (drift or push) that brought it into a solved gate's ear hushes it there */
  _e25AfterMove(from, drift = false) {
    if (this.hushed || this.held || this.silenced || !this.area) return;
    // round 24: a drift inside its release's grace is no entry (wake); a push always is
    if (
      drift &&
      this._e25GraceUntil !== undefined &&
      gameState.musicalClock &&
      gameState.musicalClock.getCurrentBeat() < this._e25GraceUntil
    )
      return;
    if (from.x === this.position.x && from.z === this.position.z) return;
    // round 21: `from` carries its y (getDistance is 3D): without it every move inside an open
    // gate's field read as an entry (NaN distance) and hushed (a release that moved at all)
    for (const g of this.area.entities) {
      if (g.type !== 'gate' || !g.isOpen || g.alwaysOpen || typeof g.e25HearsAt !== 'function')
        continue;
      if (this._frozenBy && this._frozenBy.has(g.e25Key())) continue;
      if (!g.e25HearsAt(this, this.position) || g.e25HearsAt(this, from)) continue;
      // stops where it was (outside the ear), silent and still
      this.position.x = from.x;
      this.position.y = from.y;
      this.position.z = from.z;
      this.elevation = from.elevation;
      this.hush(g);
      return;
    }
  }

  /** E25 (round 20): silent and still until the pole takes it */
  hush(byGate = null, instant = false) {
    if (this.hushed) return;
    this.hushed = true;
    this.hushedBy = byGate ? byGate.e25Key() : null;
    // round 24: it shows hushed (CreatureLook: a still pebble in its OWN colour), and the gate that
    // hushed it shows its edges once in that colour (which gate did it)
    if (this.look && this.look.setHushed) this.look.setHushed(true, instant);
    if (byGate && !instant && typeof byGate.flashHush === 'function')
      byGate.flashHush(this.ownHarmony().main);
    // round 25: STOP the song (its loop ends; stop() fades what sounds as stopAll(0.05) did), and the
    // note callback reports nothing more: a hushed creature's later notes reach no gate
    if (this.instrument && typeof this.instrument.stop === 'function' && !HUSH_R24)
      this.instrument.stop();
    else if (this.instrument && typeof this.instrument.stopAll === 'function')
      this.instrument.stopAll(0.05);
    this.currentNote = null;
    this.soundingNotes.length = 0;
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.forces.length = 0;
    this.placeMesh();
  }

  _updateMovementInner(deltaTime, elevationGrid) {
    // E3: an anchored creature never moves
    if (this.anchored) {
      this.forces.length = 0;
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.placeMesh();
      return;
    }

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
    if (!E25_ON || this._pushing) return this._pushInner(dx, dz);
    const from = {
      x: this.position.x,
      y: this.position.y,
      z: this.position.z,
      elevation: this.elevation,
    };
    const moved = this._pushInner(dx, dz);
    if (moved) this._e25AfterMove(from);
    return moved && !this.hushed;
  }

  _pushInner(dx, dz) {
    if (this.held || this.silenced || this._pushing || this.anchored) return false;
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
