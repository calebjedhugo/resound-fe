import { MusicalClock } from 'resound-sound';

// World time runs on between the clock's updates by the wall clock, but
// never further than this (ms): a stalled frame doesn't run it ahead
const MAX_IN_FRAME_MS = 50;

/**
 * The world's musical clock, with WORLD TIME: the clock's beats counted in ms
 * at the tempo the world was entered at. Everything that judges a
 * performance reads it (core/worldTime), so one sung on the pulse is the
 * same performance whatever the pulse does meanwhile (PortalManager's
 * tempo). Until the pulse first moves, or the game is first paused, it IS
 * the wall clock.
 */
class WorldClock extends MusicalClock {
  constructor(tempo) {
    super(tempo);
    this.entryTempo = tempo;
    this._pulseMoved = false;
    this._epochMs = 0; // world time at beat 0, once the pulse has moved
    this._updatedAtMs = 0; // wall time of the last update
  }

  update(deltaTime) {
    super.update(deltaTime);
    this._updatedAtMs = Date.now();
  }

  setTempo(tempo) {
    if (tempo !== this.entryTempo) this._leaveWallClock();
    super.setTempo(tempo);
  }

  /** The game is paused: world time stands still with the beat from here on. */
  pause() {
    this._leaveWallClock();
  }

  /** World time takes over, continuous with the wall clock. */
  _leaveWallClock() {
    if (this._pulseMoved) return;
    this._pulseMoved = true;
    this._updatedAtMs = Date.now();
    this._epochMs = this._updatedAtMs - (this.getCurrentBeat() * 60000) / this.entryTempo;
  }

  /** @returns {number} now, in world time (ms) */
  worldNow() {
    if (!this._pulseMoved) return Date.now();
    const inFrame = Math.max(0, Math.min(MAX_IN_FRAME_MS, Date.now() - this._updatedAtMs));
    const beat = this.getCurrentBeat() + (inFrame / 1000) * this.beatsPerSecond;
    return this._epochMs + (beat * 60000) / this.entryTempo;
  }
}

export default WorldClock;
