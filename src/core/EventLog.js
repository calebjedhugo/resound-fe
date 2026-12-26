/**
 * EventLog - the last minute or so of what happened in the world, for a bug
 * report (ui/BugReporter): the notes that reached the listeners, and what the
 * gates, the pole and the player did. Two rings, so a loud room's notes never
 * push the events out. In memory only; writing one entry is all it costs.
 */
import gameState from 'core/GameState';

const MAX_NOTES = 600;
const MAX_EVENTS = 300;

const notes = [];
const events = [];

function push(ring, max, entry) {
  if (ring.length >= max) ring.shift();
  ring.push(entry);
}

const beatNow = () => (gameState.musicalClock ? gameState.musicalClock.getCurrentBeat() : null);

const EventLog = {
  /**
   * @param {string} type - 'gate-open', 'take', 'cross'...
   * @param {object} [detail] - plain values only (it is written as JSON)
   */
  add(type, detail = {}) {
    push(events, MAX_EVENTS, { at: Date.now(), beat: beatNow(), type, ...detail });
  },

  /** A note emitted to the listeners (ListeningManager.emitNote). */
  note(noteEvent) {
    const { sourceArea, sourcePosition } = noteEvent;
    push(notes, MAX_NOTES, {
      beat: beatNow(),
      pitch: noteEvent.pitch,
      length: noteEvent.length,
      area: sourceArea ? sourceArea.id : null,
      x: sourcePosition ? sourcePosition.x : null,
      z: sourcePosition ? sourcePosition.z : null,
    });
  },

  read() {
    return { events: [...events], notes: [...notes] };
  },

  reset() {
    notes.length = 0;
    events.length = 0;
  },
};

export default EventLog;
