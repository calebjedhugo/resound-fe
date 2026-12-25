/**
 * E24 PROTOTYPE (round 20): the WORLD PULSE's time axis.
 *
 * Every gate judges in "world ms": the world clock's beats scaled by the
 * world's ENTRY tempo (fixed for the session). While the tempo never
 * changes this is the wall clock (offset by a constant), so a level with
 * no tempo data judges exactly as today; when the pulse speeds up or slows
 * down, a song's notes, a loop's deadline and a gate's windows stretch with
 * it, so a performance on the pulse is the same performance at any tempo.
 * Knob: PULSE=0 = today's wall clock (for comparisons).
 */
import gameState from 'core/GameState';

const ENV = (typeof process !== 'undefined' && process.env) || {};
export const PULSE_ON = ENV.PULSE !== '0';
// E25 PROTOTYPE knob (round 20): E25=0 = no freeze (keys) and no hush (strangers)
export const E25_ON = ENV.E25 !== '0';
// knob: WORLDMS=0 judges on the wall clock (today) while the pulse still follows the player
const WORLD_MS_ON = ENV.WORLDMS !== '0';

let seenClock = null;
let refTempo = 120;
let epochMs = 0;

function adopt(clock) {
  seenClock = clock;
  refTempo = clock.tempo;
  const now = Date.now();
  // the wall time of the clock's last update, so worldNow interpolates inside a frame
  // eslint-disable-next-line no-underscore-dangle
  clock._wallAt = now;
  const realUpdate = clock.update.bind(clock);
  // eslint-disable-next-line no-param-reassign
  clock.update = (dt) => {
    realUpdate(dt);
    // eslint-disable-next-line no-underscore-dangle, no-param-reassign
    clock._wallAt = Date.now();
  };
  epochMs = now - (clock.getCurrentBeat() * 60000) / refTempo;
  // until the pulse first changes, world time IS the wall clock (exactly today's judging)
  // eslint-disable-next-line no-underscore-dangle, no-param-reassign
  clock._pulseMoved = false;
  const realSetTempo = clock.setTempo.bind(clock);
  // eslint-disable-next-line no-param-reassign
  clock.setTempo = (t) => {
    // eslint-disable-next-line no-underscore-dangle
    if (t !== refTempo && !clock._pulseMoved) {
      // world time takes over from here, continuous with the wall clock
      const wall = Date.now();
      // eslint-disable-next-line no-underscore-dangle, no-param-reassign
      clock._pulseMoved = true;
      epochMs = wall - (clock.getCurrentBeat() * 60000) / refTempo;
      // eslint-disable-next-line no-underscore-dangle, no-param-reassign
      clock._wallAt = wall;
    }
    realSetTempo(t);
  };
}

/** Now, in world ms (beats at the entry tempo). */
export function worldNow() {
  const clock = gameState.musicalClock;
  if (!PULSE_ON || !WORLD_MS_ON || !clock) return Date.now();
  if (clock !== seenClock) adopt(clock);
  // eslint-disable-next-line no-underscore-dangle
  if (!clock._pulseMoved) return Date.now();
  // eslint-disable-next-line no-underscore-dangle
  const inFrame = Math.max(0, Math.min(50, Date.now() - clock._wallAt));
  const beat = clock.getCurrentBeat() + (inFrame / 1000) * clock.beatsPerSecond;
  return epochMs + (beat * 60000) / refTempo;
}

/** The tempo world ms are counted in (the entry tempo); today's: the clock's own. */
export function worldTempo() {
  const clock = gameState.musicalClock;
  if (!clock) return 120;
  if (!PULSE_ON || !WORLD_MS_ON) return clock.tempo;
  if (clock !== seenClock) adopt(clock);
  return refTempo;
}
