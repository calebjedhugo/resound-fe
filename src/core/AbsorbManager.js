/**
 * AbsorbManager — the pole (ruled 2026-11-23, replacing recording and tape
 * playback; DESIGN.md "The inventory holds CREATURES").
 *
 *  - R ABSORBS: the nearest absorbable creature (active area, within its
 *    absorbRange — the old recording rule) goes into the cursor slot, or,
 *    with a creature already there, into a new slot at the end of the strip
 *    (core/Tape.slotForAbsorb). Nothing in reach, or a full strip: the grey
 *    slot flash, nothing happens.
 *  - Space RELEASES the cursor slot's creature RELEASE_DISTANCE ahead along
 *    the effective camera heading, on walkable floor of the player's own
 *    layer where its body fits (releaseSpot). An empty slot or no such spot:
 *    the grey flash. The slot is empty after.
 * One pole action at a time: R and Space during one are ignored.
 *
 * The pole never goes through a GATE, open or closed, plain or linked, and
 * is never used from inside one (ruled 2026-11-28; core/poleReach
 * poleReaches / gateAround). A refusal for a gate is shown, not only
 * flashed: with a gate in the pole's way the rod jabs out, BOUNCES off the
 * gate's face and sparks fly there (entities/PoleSparks); standing in a
 * gate, the rod stays in the hand and only sparks fly from it. Either way
 * the slot flashes grey as any refusal does, its detail saying why
 * (`poleRefused: 'gate' | 'in-gate'`; plus `releaseRefused` for Space, so
 * the release marker flares red too).
 *
 * The look (entities/PoleLook, entities/CreatureLook's suck): an absorb
 * EXTENDS the pole until its tip touches the creature's near surface (the
 * side facing the player), DRAWS the creature into the tip — deformed toward
 * it, near side first, far side last, never just shrunk — FLARES the tip in
 * the creature's colour and RETRACTS. A release is the same in reverse:
 * extend to the spot, flare, the creature pours out of the tip and reforms,
 * retract, and only then does it come alive.
 *
 * Gameplay commits at fixed moments: the creature is HELD (silent, still:
 * Creature.hold) and lands in its slot the moment the tip connects, and its
 * body leaves its area once drawn in; a released creature is in its area
 * (dormant: Creature data.dormant) from the moment the pole sets out, and
 * wakes when the pole is back. Every creature moved is remembered per
 * puzzle (core/WorldMemory), so a pruned area rebuilds without
 * duplicating or losing one.
 */
import gameState from 'core/GameState';
import EventLog from 'core/EventLog';
import AudioPrewarm from 'core/AudioPrewarm';
import CameraController from 'core/CameraController';
import CollisionDetector from 'core/CollisionDetector';
import WorldMemory from 'core/WorldMemory';
import HintMemory from 'core/HintMemory';
import Tape from 'core/Tape';
import {
  REACH_HALF_ANGLE,
  bodyCentreOf,
  gateAround,
  offCentre,
  openDoorAround,
  poleReaches,
} from 'core/poleReach';
import { getDistance } from 'core/utils';
import { messiaenColourCached, midiOf } from 'core/messiaenColour';
import {
  CREATURE_HOVER_HEIGHT,
  DEFAULT_CREATURE_SIZE,
  ELEVATION_HEIGHT,
  RELEASE_DISTANCE,
  RELEASE_LATE_GRACE_BEATS,
  WORLD_SCALE,
} from 'core/constants';
import Creature from 'entities/Creature';
import Gate, { songMidis } from 'entities/Gate';
import { harmonyLightInto } from 'entities/CreatureLook';
import PoleLook from 'entities/PoleLook';
import { SPARK_COLOUR } from 'entities/PoleSparks';
import flashSlot from 'ui/slotFlash';

// The timeline, in seconds (scaled by the dev slow-motion factor)
export const POLE_TIMES = Object.freeze({
  extend: 0.25, // the pole reaches the creature (or the spot)
  draw: 0.5, // the creature is drawn in (or pours out)
  flare: 0.12, // the tip flares in the creature's colour
  retract: 0.25, // back into the hand
});

// A bounce off a gate (seconds, scaled by the dev slow-motion factor): a
// quick jab out to the gate's face (accelerating: it hits), then snapped
// back (fast at first, easing home) while the tip's flare dies
export const BOUNCE_TIMES = Object.freeze({ extend: 0.16, rebound: 0.3 });
// With no creature in mind, R still meets a gate this far straight ahead
// (world units: a creature seen through a door is in another area)
export const BOUNCE_REACH = 5;
// The tip stops this far short of the gate's face (its radius and a little:
// a door's panel writes depth, and the tip draws over it)
const BOUNCE_STANDOFF = 0.06;

// A release's reach-out, flare and pour (extend + flare + draw) fit into
// the time left before the beat it sings on, finishing this long before it
// (a frame's margin) — but never quicker than RELEASE_MIN_EMERGE_S: past
// that the creature starts singing while it still pours out
const RELEASE_EMERGE_MARGIN_S = 0.03;
export const RELEASE_MIN_EMERGE_S = 0.25;
const RELEASE_EMERGE_S = POLE_TIMES.extend + POLE_TIMES.flare + POLE_TIMES.draw;

/** The door's other face, where it is in another area and can be shut, or null. */
function farFace(gate) {
  const far = gate._earPartner();
  return far && far.area !== gate.area && !far.alwaysOpen ? far : null;
}

/**
 * Does a creature let out COMPLETE a closed gate? Every pitch it sings is
 * named by the gate's song, and with it the gate hears exactly the pitches
 * that song names (a doubled one is one pitch). Whole songs count, not only
 * what sounds this instant: a singer between two songs is there too. A timed
 * gate counts its own area's voices; a chord gate what it hears now.
 */
function completes(gate, creature, mine, area) {
  const names = gate._chordSet;
  if (![...mine].every((midi) => names.has(midi))) return false;
  const heard = gate.mode === 'chord' ? gate._collectHeard(new Set()) : new Set();
  mine.forEach((midi) => heard.add(midi));
  if (gate.mode !== 'chord') {
    for (const other of area.entityManager.getByType('creature')) {
      const sings = other !== creature && !other.silenced && !other.hushed && !other.ambient;
      if (sings && gate.hearsAt(other, other.position)) {
        songMidis(other.song).forEach((midi) => heard.add(midi));
      }
    }
  }
  return heard.size === names.size && [...names].every((midi) => heard.has(midi));
}

/**
 * A creature let out in `area`, first heard at beat `heardFrom`: what the
 * shut gates that hear it may flash for it (DESIGN.md "What may flash"). An
 * open gate ignores it. A pending wake is settled by this, the player's own
 * act (Gate.cancelWakeCheck). For a timed gate:
 *  - it completes the gate: a while later, one whole song on, a gate still
 *    shut judges again whatever it was excusing (Gate.rearmAt);
 *  - a correct take is under way and the release completes ANOTHER gate: the
 *    music is moving on, so this one breaks off quietly;
 *  - the voice is wrong for it, and completes no other gate: it judges from
 *    the voice's first note, and flashes.
 */
export function noteRelease(creature, area, heardFrom) {
  const mine = songMidis(creature.song);
  const gates = area.entityManager
    .getByType('gate')
    .filter((g) => !g.alwaysOpen && g.hearsAt(creature, creature.position));
  const complete = new Set(gates.filter((g) => completes(g, creature, mine, area)));
  // ...newly: not a chord already settling
  const done = [...complete].filter((g) => !g.isOpen && !(g.mode === 'chord' && g._inProgress));

  for (const gate of gates) {
    if (!gate.isOpen) {
      const timed = gate.mode !== 'chord';
      const far = farFace(gate);
      const faces = far ? [gate, far] : [gate];
      const timedFaces = faces.filter((face) => face.mode !== 'chord');
      if (timed && complete.has(gate)) gate.rearmAt(heardFrom + gate._songBeats + 0.5);
      faces.forEach((face) => face.cancelWakeCheck());
      if (gate._inProgress) {
        const partner = gate._earPartner();
        if (done.some((other) => other !== gate && other !== partner)) {
          timedFaces.forEach((face) => face.quietUntil(heardFrom + face._songBeats + 0.5));
        }
      } else if (timed && done.length === 0 && ![...mine].every((m) => gate._chordSet.has(m))) {
        timedFaces.forEach((face) => face.rearmAt(heardFrom));
      }
    }
  }
}

/**
 * The beat a Space pressed at `beat` releases on: the beat just past, within
 * RELEASE_LATE_GRACE_BEATS of it (it sounds at once, as the tape's playback
 * started), else the next one. (A press exactly on a beat is that beat.)
 * @param {number} beat
 * @returns {number}
 */
export function releaseBeatFor(beat) {
  const last = Math.floor(beat + 1e-9);
  return beat - last < RELEASE_LATE_GRACE_BEATS ? last : last + 1;
}

// The tip rests this far out from the body's surface (a fraction of its
// radius): touching it, never inside it
const CONTACT_GAP = 0.04;

// Where the tip comes at a creature from, past the eye (world units): this
// far to the view's right and down, toward the hand holding the pole
const CONTACT_FROM = Object.freeze({ right: 2.2, down: 1.5 });

const ease = (k) => {
  const t = Math.min(1, Math.max(0, k));
  return t * t * (3 - 2 * t);
};

const srgbOf = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const cssOf = ([r, g, b]) =>
  `rgb(${[r, g, b].map((c) => Math.round(255 * Math.min(1, Math.max(0, srgbOf(c))))).join(', ')})`;

let nextSlotId = 1;

class AbsorbManager {
  constructor() {
    this.pole = null; // entities/PoleLook, once initialize() gives it the world's lights
    this._action = null; // the pole action under way, or null
    this._slowmo = 1;
    this._spot = { x: 0, y: 0, z: 0, valid: false, level: 0 };
    this._tip = { x: 0, y: 0, z: 0 };
    this._releaseCentre = { x: 0, y: 0, z: 0 };
    this._colour = [1, 1, 1];
    // Where a gate stops the pole (poleReaches' hit), and scratch for it
    this._hit = { gate: null, x: 0, y: 0, z: 0, nx: 0, nz: 0 };
    this._probe = { gate: null, x: 0, y: 0, z: 0, nx: 0, nz: 0 };
    this._centre = { x: 0, y: 0, z: 0 };
    this._ahead = { x: 0, y: 0, z: 0 };
    // Refusals thrown so far, by why (tests, debugging)
    this.refusals = { gate: 0, 'in-gate': 0 };
  }

  /**
   * Build the pole, its scene lit like `mainScene` (main.js).
   * @param {THREE.Scene} [mainScene]
   */
  initialize(mainScene = null) {
    const lights = mainScene ? mainScene.children.filter((child) => child.isLight) : [];
    this.pole = new PoleLook(lights);
  }

  /** Is a pole action under way? (R and Space are ignored while one is.) */
  get busy() {
    return this._action !== null;
  }

  /** The action under way: 'absorb', 'release', 'bounce' (off a gate) or null. */
  get kind() {
    return this._action ? this._action.kind : null;
  }

  /** Where the pole is reaching for in the action under way (world), or null. */
  get reachingFor() {
    return this._action ? this._tip : null;
  }

  /**
   * Dev only: run the pole's animations `factor` times slower (1 = normal),
   * so frames mid-animation can be inspected.
   */
  setSlowmo(factor = 1) {
    this._slowmo = Math.max(1e-3, factor);
    return this._slowmo;
  }

  /**
   * The creature R would absorb now, or null: of those in the pole's reach
   * (in range, in front, in sight: core/poleReach — the very list the ×N
   * reach mark counts), the best centred and nearest (`reachScore`).
   */
  target() {
    let best = null;
    for (const creature of gameState.absorb.inRange) {
      if (!creature.held && (!best || creature.reachScore < best.reachScore)) best = creature;
    }
    return best;
  }

  /** R: absorb the nearest absorbable creature (see the header). */
  absorb() {
    if (this.busy) return false;
    // A full strip takes nothing, except from a door's cell: a body outside
    // it can fill the player's only way out, so the strip grows past its cap
    const inDoor = Boolean(openDoorAround(gameState.activeArea, gameState.player.position));
    if (!Tape.hasRoom() && !inDoor) {
      flashSlot('silent');
      return false;
    }
    if (this._refusedInGate(null, true)) return false;
    const creature = this.target();
    // In a door's cell with nothing to take across its facing side: refused
    // as in any gate, never a bounce off the door the player stands in
    if (!creature && inDoor) {
      this._refusedInGate(null);
      return false;
    }
    if (!creature) {
      if (this._gateInTheWay(this._hit)) this._bounce(this._hit, null);
      else flashSlot('silent');
      return false;
    }
    // As good as gone from the PRESS on: it opens no gate any more, and every
    // gate it is a key of closes now, so nobody can step into one while the
    // pole is still reaching
    creature.reachedFor = true;
    EventLog.add('take', { song: creature.song, position: { ...creature.position } });
    Gate.singerTaken(creature);
    Gate.keyTaken(creature);
    this._action = {
      kind: 'absorb',
      phase: 'extend',
      t: 0,
      creature,
      connected: false,
      pastCap: inDoor,
    };
    this._contactOn(creature, this._tip);
    this._showPole(0, 0);
    return true;
  }

  /** Space: release the cursor slot's creature ahead (see the header). */
  release() {
    if (this.busy) return false;
    const { inventory, activeSlot } = gameState.player;
    const held = inventory[activeSlot];
    const area = gameState.activeArea;
    if (!held || !area) {
      flashSlot('silent');
      return false;
    }
    // A creature in hand and nowhere good for it: the floor marker flares
    // red too (ui/ReleaseMarker)
    if (this._refusedInGate({ releaseRefused: true })) return false;
    const spot = this.releaseSpot(held.spec.size);
    if (!spot.valid) {
      if (this._gateOnTheWayTo(spot, held.spec.size, this._hit)) {
        this._bounce(this._hit, { releaseRefused: true });
      } else {
        flashSlot('silent', { releaseRefused: true });
      }
      return false;
    }
    // Its first note sounds on the beat of the press (the late grace) or
    // the next, and its schedule starts again from that beat
    const clock = gameState.musicalClock;
    const now = clock ? clock.getCurrentBeat() : 0;
    const firstSingBeat = held.spec.drone ? now : releaseBeatFor(now);
    // Out of the slot and into the world, dormant (all of it still in the
    // tip, out of reach and still) until the pole is back — singing from
    // that beat whatever the pole is doing
    const creature = new Creature(
      { x: spot.x, y: spot.y, z: spot.z },
      { ...held.spec, dormant: true, firstSingBeat }
    );
    area.entityManager.add(creature);
    EventLog.add('release', { song: creature.song, position: { ...creature.position } });
    // Its voice and first song built NOW, so the beat it sings on builds
    // nothing (a fresh instrument has no voice yet; core/AudioPrewarm)
    AudioPrewarm.prepareNow(creature.instrument, creature.song, gameState.musicalClock?.tempo);
    WorldMemory.release(creature, area.id);
    noteRelease(creature, area, creature.drone ? creature.nextSingBeat : firstSingBeat);
    inventory[activeSlot] = null;
    for (let i = 0; i < 3; i += 1) this._colour[i] = held.colour[i];
    this._contactOn(creature, this._tip);
    creature.look.setSuck(1, this._tip);
    // ...and the pole out, the flare and the pour fit before that beat
    // (a drone has no beat to fit: it sounds from the press)
    const untilBeat =
      clock && !creature.drone ? clock.beatsToMs(Math.max(0, firstSingBeat - now)) / 1000 : 0;
    const fit = Math.max(RELEASE_MIN_EMERGE_S, untilBeat - RELEASE_EMERGE_MARGIN_S);
    const scale = Math.min(1, fit / RELEASE_EMERGE_S);
    this._action = { kind: 'release', phase: 'extend', t: 0, creature, scale };
    this._showPole(0, 0);
    return true;
  }

  /**
   * Advance the pole action under way (main.js, after the areas update).
   * @param {number} deltaTime - seconds
   */
  update(deltaTime) {
    const dt = Math.max(0, deltaTime) / this._slowmo;
    if (this.pole) this.pole.update(dt); // sparks in the air
    const action = this._action;
    if (!action) return;
    action.t += dt;
    if (action.kind === 'absorb') this._advanceAbsorb(action);
    else if (action.kind === 'bounce') this._advanceBounce(action);
    else this._advanceRelease(action);
  }

  /**
   * Is the player standing in a gate (their centre in its cell)? Then the
   * pole is refused there: no rod, sparks from the hand, the grey flash (with
   * `detail`). One exception: from a DOOR's cell R takes across its facing
   * side (core/poleReach openDoorAround).
   */
  _refusedInGate(detail, forTake = false) {
    const area = gameState.activeArea;
    const { position, elevation } = gameState.player;
    const door = forTake ? openDoorAround(area, position) : null;
    if (door) {
      const other = area.entityManager
        .getByType('gate')
        .some((g) => g !== door && g._playerInside());
      if (!other) return false;
    }
    if (!gateAround(area, position, Math.round(elevation || 0))) return false;
    this.refusals['in-gate'] += 1;
    flashSlot('silent', { ...detail, poleRefused: 'in-gate' });
    if (this.pole) this.pole.sparkAtHand();
    return true;
  }

  /**
   * R found nothing in reach: is a GATE what stopped it? Of the creatures
   * that would be in reach but for a gate (in range, in front, the pole's
   * line stopped first by a gate), the best placed as R ranks them; else a
   * gate straight ahead within BOUNCE_REACH (an open door shows a creature
   * in ANOTHER area: R aimed at it meets the door). Writes where the pole
   * meets the gate into `out`.
   */
  _gateInTheWay(out) {
    const area = gameState.activeArea;
    if (!area || !area.entityManager) return false;
    const eye = gameState.player.position;
    const [yaw] = CameraController.getView(gameState);
    const probe = this._probe;
    let best = Infinity;
    for (const creature of area.entityManager.getByType('creature')) {
      if (creature.held || creature.silenced || creature.ambient) continue; // eslint-disable-line no-continue
      const distance = getDistance(creature.position, eye);
      if (distance > creature.absorbRange) continue; // eslint-disable-line no-continue
      const off = offCentre(creature, yaw);
      if (off === Infinity) continue; // eslint-disable-line no-continue
      poleReaches(area, eye, bodyCentreOf(creature, this._centre), probe);
      const score = off / REACH_HALF_ANGLE + distance / Math.max(creature.absorbRange, 1e-6);
      if (probe.gate && score < best) {
        best = score;
        Object.assign(out, probe);
      }
    }
    if (best < Infinity) return true;
    const ahead = this._ahead;
    ahead.x = eye.x - Math.sin(yaw) * BOUNCE_REACH;
    ahead.y = eye.y;
    ahead.z = eye.z - Math.cos(yaw) * BOUNCE_REACH;
    poleReaches(area, eye, ahead, out);
    return Boolean(out.gate);
  }

  /**
   * Space found no good spot: is a gate in the pole's way to it (the spot
   * of a body of `radius`)? Writes where the pole meets it into `out`.
   */
  _gateOnTheWayTo(spot, radius, out) {
    const centre = this._centre;
    centre.x = spot.x;
    centre.y = spot.y + radius + CREATURE_HOVER_HEIGHT;
    centre.z = spot.z;
    poleReaches(gameState.activeArea, gameState.player.position, centre, out);
    return Boolean(out.gate);
  }

  /** The pole jabs out to the gate at `hit`, sparks, bounces back. */
  _bounce(hit, detail) {
    this.refusals.gate += 1;
    flashSlot('silent', { ...detail, poleRefused: 'gate' });
    // Its tip just short of the face, back along the line toward the eye
    const eye = gameState.player.position;
    const bx = eye.x - hit.x;
    const by = eye.y - hit.y;
    const bz = eye.z - hit.z;
    const back = Math.hypot(bx, by, bz) || 1;
    const standoff = Math.min(BOUNCE_STANDOFF, back);
    this._tip.x = hit.x + (bx / back) * standoff;
    this._tip.y = hit.y + (by / back) * standoff;
    this._tip.z = hit.z + (bz / back) * standoff;
    for (let i = 0; i < 3; i += 1) this._colour[i] = SPARK_COLOUR[i];
    this._action = {
      kind: 'bounce',
      phase: 'extend',
      t: 0,
      at: { x: this._tip.x, y: this._tip.y, z: this._tip.z },
      nx: hit.nx,
      nz: hit.nz,
      gate: hit.gate,
    };
    this._showPole(0, 0);
  }

  _advanceBounce(action) {
    const { extend, rebound } = BOUNCE_TIMES;
    if (action.phase === 'extend') {
      const k = Math.min(1, action.t / extend);
      this._showPole(k * k, 0);
      if (action.t < extend) return;
      // It hits: sparks off the face
      if (this.pole) this.pole.sparkAt(action.at, action.nx, action.nz);
      action.t -= extend;
      action.phase = 'rebound';
    }
    if (action.phase === 'rebound') {
      const k = Math.min(1, action.t / rebound);
      this._showPole((1 - k) ** 3, Math.max(0, 1 - k * 3));
      if (action.t < rebound) return;
      this._finish();
    }
  }

  _advanceAbsorb(action) {
    const { creature } = action;
    const { extend, draw, flare, retract } = POLE_TIMES;
    if (action.phase === 'extend') {
      // It may still drift until the tip connects: follow it
      this._contactOn(creature, this._tip);
      this._showPole(ease(action.t / extend), 0);
      if (action.t < extend) return;
      if (!this._connect(action)) {
        this._next(action, 'retract');
        return;
      }
      this._next(action, 'draw');
    }
    if (action.phase === 'draw') {
      creature.look.setSuck(ease(action.t / draw), this._tip);
      this._showPole(1, 0);
      if (action.t < draw) return;
      // All of it is in the tip: its body leaves the world
      if (creature.area && creature.area.entityManager.get(creature.id)) {
        creature.area.entityManager.remove(creature.id);
      }
      this._next(action, 'flare');
    }
    if (action.phase === 'flare') {
      this._showPole(1, 1);
      if (action.t < flare) return;
      this._next(action, 'retract');
    }
    if (action.phase === 'retract') {
      const k = action.t / retract;
      this._showPole(1 - ease(k), action.connected ? 1 - k : 0);
      if (action.t < retract) return;
      this._finish();
    }
  }

  _advanceRelease(action) {
    const { creature, scale } = action;
    const { retract } = POLE_TIMES;
    const extend = POLE_TIMES.extend * scale;
    const flare = POLE_TIMES.flare * scale;
    const draw = POLE_TIMES.draw * scale;
    if (action.phase === 'extend') {
      this._showPole(ease(action.t / extend), 0);
      if (action.t < extend) return;
      this._next(action, 'flare');
    }
    if (action.phase === 'flare') {
      this._showPole(1, Math.min(1, action.t / flare));
      if (action.t < flare) return;
      this._next(action, 'pour');
    }
    if (action.phase === 'pour') {
      const k = action.t / draw;
      creature.look.setSuck(1 - ease(k), this._tip);
      // The flare dies as the creature starts to pour out
      this._showPole(1, Math.max(0, 1 - k * 4));
      if (action.t < draw) return;
      creature.look.setSuck(0);
      this._next(action, 'retract');
    }
    if (action.phase === 'retract') {
      this._showPole(1 - ease(action.t / retract), 0);
      if (action.t < retract) return;
      this._finish();
    }
  }

  /** The next phase starts with the time the last one overran. */
  _next(action, phase) {
    let spent = POLE_TIMES[action.phase === 'pour' ? 'draw' : action.phase];
    // A release's way out is fitted to its beat (release)
    if (action.kind === 'release' && action.phase !== 'retract') spent *= action.scale;
    action.t = Math.max(0, action.t - spent);
    action.phase = phase;
  }

  /**
   * The tip touches the creature: it is held (silent from this moment) and
   * lands in its slot. False if it can't be had any more (gone, or the
   * strip filled up meanwhile): the pole comes back empty.
   */
  _connect(action) {
    const { creature } = action;
    const inWorld = creature.area && creature.area.entityManager.get(creature.id) === creature;
    if (!inWorld || creature.held) return false;
    const slot = Tape.slotForAbsorb(action.pastCap);
    if (slot < 0) return false;
    this._colourOf(creature, this._colour);
    const spec = creature.toSpec();
    // No timed gate that heard it, nor its door's other face, flashes for its
    // going
    for (const gate of creature.area.entityManager.getByType('gate')) {
      if (gate.mode !== 'chord' && gate.hearsAt(creature, creature.position)) {
        gate.quietAfterTake();
        const far = farFace(gate);
        if (far) far.quietAfterTake();
      }
    }
    creature.hold();
    gameState.player.inventory[slot] = {
      id: `creature_${nextSlotId}`,
      spec,
      colour: [...this._colour],
      css: cssOf(this._colour),
    };
    nextSlotId += 1;
    WorldMemory.absorb(creature);
    HintMemory.retire('record'); // the absorb lesson (puzzle id "record")
    action.connected = true;
    return true;
  }

  _finish() {
    const action = this._action;
    this._action = null;
    if (action && action.kind === 'absorb') action.creature.reachedFor = false;
    if (this.pole) this.pole.hide();
    if (action && action.kind === 'release') {
      action.creature.look.setSuck(0);
      action.creature.wake();
      HintMemory.retire('playback'); // the release lesson (puzzle id "playback")
    }
  }

  /**
   * Finish the action under way at once (a crossing): an absorb not yet
   * connected comes back empty; one connected is complete (the body
   * leaves); a release comes alive where it is.
   */
  finishNow() {
    // Sparks off this area's gate would hang in the next area's space
    if (this.pole) this.pole.sparks.clear();
    const action = this._action;
    if (!action) return;
    if (action.kind === 'absorb' && action.connected) {
      const { creature } = action;
      if (creature.area && creature.area.entityManager.get(creature.id)) {
        creature.area.entityManager.remove(creature.id);
      }
    }
    this._finish();
  }

  /** A new world (or the menu): drop the action, the pole in hand. */
  reset() {
    this._action = null;
    if (this.pole) this.pole.clear();
  }

  /**
   * Draw the pole over the main view (main.js render, right after it).
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Camera} camera
   */
  render(renderer, camera) {
    if (this.pole) this.pole.render(renderer, camera);
  }

  /**
   * Where Space would release a creature of `radius` now: RELEASE_DISTANCE
   * ahead along the EFFECTIVE camera heading (mouse offset included, as the
   * waystone gate aims), on the player's own layer. Valid only if every
   * cell the body covers is walkable at that layer (no cliff edge under
   * it, off-grid, ramp) and holds no wall, gate (open or not), fountain or
   * waystone, nothing on the way there is a wall or gate (open or not: the
   * pole never goes through a gate), the pole can get where it lands
   * (core/poleReach poleReaches: never past a wall's corner, nor any gate;
   * so never from inside a gate), and the body collides with nothing
   * (creatures, the player). The same object
   * every call (no garbage: the release hint asks every frame).
   * @param {number} [radius]
   * @returns {{x:number, y:number, z:number, valid:boolean}}
   */
  releaseSpot(radius = DEFAULT_CREATURE_SIZE) {
    const spot = this._spot;
    spot.valid = false;
    const area = gameState.activeArea;
    if (!area || !area.elevationGrid) return spot;
    const grid = area.elevationGrid;
    const { position, elevation } = gameState.player;
    const [yaw] = CameraController.getView(gameState);
    const dx = -Math.sin(yaw);
    const dz = -Math.cos(yaw);
    spot.x = position.x + dx * RELEASE_DISTANCE;
    spot.z = position.z + dz * RELEASE_DISTANCE;
    const level = Math.round(elevation || 0);
    spot.level = level;
    spot.y = level * ELEVATION_HEIGHT;
    // On a ramp's slope there is no layer to put it on
    if (Math.abs((elevation || 0) - level) > 1e-6) return spot;

    // Every cell the body's footprint touches
    const lo = grid.worldToGrid(spot.x - radius, spot.z - radius);
    const hi = grid.worldToGrid(spot.x + radius, spot.z + radius);
    for (let gz = lo.z; gz <= hi.z; gz += 1) {
      for (let gx = lo.x; gx <= hi.x; gx += 1) {
        if (!this._cellTakes(area, gx, gz, level, true)) return spot;
      }
    }
    // ...and the way there (no reaching through a wall's corner)
    for (let third = 1; third <= 2; third += 1) {
      const f = third / 3;
      const cell = grid.worldToGrid(
        position.x + dx * RELEASE_DISTANCE * f,
        position.z + dz * RELEASE_DISTANCE * f
      );
      if (!this._cellTakes(area, cell.x, cell.z, level, false)) return spot;
    }
    const centre = this._releaseCentre;
    centre.x = spot.x;
    centre.y = spot.y + radius + CREATURE_HOVER_HEIGHT;
    centre.z = spot.z;
    if (!poleReaches(area, position, centre)) return spot;
    const blocked = CollisionDetector.checkCollision(
      { x: spot.x, y: spot.y, z: spot.z },
      radius,
      '__released__',
      area
    );
    spot.valid = !blocked;
    return spot;
  }

  /**
   * Can a cell take a released body at `level`? (`whole`: the body stands
   * on it — or only passes over it.)
   */
  _cellTakes(area, gx, gz, level, whole) {
    const grid = area.elevationGrid;
    if (!grid.inBounds(gx, gz)) return false;
    if (!grid.hasLevel(gx, gz, level)) return false;
    if (whole && grid.getRamp(gx, gz)) return false;
    const cellX = gx * WORLD_SCALE;
    const cellZ = gz * WORLD_SCALE;
    const y = level * ELEVATION_HEIGHT;
    for (const e of area.entities) {
      const there =
        Math.abs(e.position.x - cellX) < WORLD_SCALE / 2 &&
        Math.abs(e.position.z - cellZ) < WORLD_SCALE / 2 &&
        Math.abs(e.position.y - y) < ELEVATION_HEIGHT / 2;
      if (there) {
        if (e.type === 'wall') return false;
        if (e.type === 'gate') return false; // the pole never goes through one
        if (whole && (e.type === 'fountain' || e.type === 'waystone')) return false;
      }
    }
    return true;
  }

  /**
   * The tip's touch on `creature`, written into `out`: the point of its
   * body's near surface facing where the pole comes from — the player's
   * eye, offset to the right and down toward the hand (CONTACT_FROM), so
   * the pole meets the body on its near flank and the body's pull into the
   * tip is seen from the side, not end-on.
   */
  _contactOn(creature, out) {
    const { look } = creature;
    let cx = creature.position.x;
    let cy = creature.position.y + creature.size + CREATURE_HOVER_HEIGHT;
    let cz = creature.position.z;
    if (look) {
      cx = look.object.position.x;
      cy = look.object.position.y + look.float.position.y;
      cz = look.object.position.z;
    }
    const eye = gameState.player.position;
    const [yaw] = CameraController.getView(gameState);
    // The view's right (forward is (-sin yaw, 0, -cos yaw))
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    let ex = eye.x + rx * CONTACT_FROM.right - cx;
    let ey = eye.y - CONTACT_FROM.down - cy;
    let ez = eye.z + rz * CONTACT_FROM.right - cz;
    const length = Math.hypot(ex, ey, ez) || 1;
    ex /= length;
    ey /= length;
    ez /= length;
    const reach = creature.size * (1 + CONTACT_GAP);
    out.x = cx + ex * reach;
    out.y = cy + ey * reach;
    out.z = cz + ez * reach;
    return out;
  }

  /** The colour a creature glows with (or, never lit, its song's first note's light). */
  _colourOf(creature, out) {
    if (creature.look && creature.look.harmonyColour) return creature.look.glowColourInto(out);
    const first = creature.song[0];
    const note = Array.isArray(first) ? first[0] : first;
    const harmony = note && messiaenColourCached([midiOf(note.pitch)]);
    if (harmony && harmony.main !== null) return harmonyLightInto(harmony, out);
    out[0] = 1;
    out[1] = 1;
    out[2] = 1;
    return out;
  }

  _showPole(extend, flare) {
    if (this.pole) this.pole.reach(this._tip, extend, flare, this._colour);
  }
}

// Singleton (mirrors DeployManager)
const absorbManager = new AbsorbManager();
export default absorbManager;
