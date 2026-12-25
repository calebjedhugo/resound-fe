/**
 * World time (core/WorldClock), for everything that judges what it hears:
 * never the wall clock, whose beats stretch when the pulse moves. A clock
 * that keeps none (a plain MusicalClock), or no clock, reads the wall clock.
 */
import gameState from 'core/GameState';

/** Now, in world ms. */
export function worldNow() {
  const clock = gameState.musicalClock;
  return clock && clock.worldNow ? clock.worldNow() : Date.now();
}

/** The tempo world ms are counted in (BPM). */
export function worldTempo() {
  const clock = gameState.musicalClock;
  return clock ? clock.entryTempo ?? clock.tempo : 120;
}
