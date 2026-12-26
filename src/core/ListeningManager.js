import gameState from 'core/GameState';
import EventLog from 'core/EventLog';
import { isTiedOn } from 'core/noteBeats';

// Notes heard within this many beats of the first note of a group sound
// TOGETHER (one onset, a chord when there are several): its members come
// from independent sources (two creatures, each on its own frame and its own
// timers) and never land on the same millisecond. Under a sixteenth (0.25),
// so a sixteenth run stays a run.
export const CHORD_SPREAD_BEATS = 0.13;

/**
 * ListeningManager - Global system for entities to listen to all sound sources
 * Gates and Fountains use this to capture notes from creatures and player
 *
 * Portal stage 3: listeners and sources are area-tagged (entity.area, note
 * event sourceArea). Same-area sound is delivered directly, exactly as
 * before. Sound crossing an area seam is delivered ONLY through the doorway
 * model: the seam router (installed by PortalManager) rewrites the event so
 * it appears to come from the door, with the source->partner-gate leg (plus
 * a leak penalty while the door is closed) carried as `extraDistance` —
 * listeners add it to their range checks. No router or no area info means
 * no seams exist (single-area world, unit tests): everything is one area.
 */
class ListeningManager {
  static listeners = []; // Entities that are listening

  // (noteEvent, sourceArea, listenerArea, listener) => transformed event |
  // null. Installed by PortalManager; null result = the areas share no
  // doorway (or the sound can't make the trip), so the listener hears
  // nothing. The listener rides along so a door face can hear through its
  // OWN pair with no leak (one door, two ears).
  static seamRouter = null;

  /**
   * Register an entity as a listener
   * @param {Object} entity - Entity with position, audibleRange, and onNoteCaptured callback
   */
  static registerListener(entity) {
    if (!this.listeners.includes(entity)) {
      this.listeners.push(entity);
    }
  }

  /**
   * Unregister an entity as a listener
   * @param {Object} entity - Entity to remove
   */
  static unregisterListener(entity) {
    this.listeners = this.listeners.filter((listener) => listener !== entity);
  }

  /**
   * Emit a note event (called by instruments when playing)
   * @param {Object} noteEvent - { pitch, length, timestamp, source, sourcePosition }
   *   (+ optional `dotted`, `durationBeats`: how long it sounds, in quarter
   *   beats — a tied note reports its whole held length; `tie`: a
   *   continuation is ignored by matching, see groupNotesByBeat)
   */
  static emitNote(noteEvent) {
    EventLog.note(noteEvent);
    const sourceArea = noteEvent.sourceArea || gameState.activeArea;
    this.listeners.forEach((listener) => {
      if (!listener.onNoteCaptured) return;

      const listenerArea = listener.area || gameState.activeArea;
      if (listenerArea === sourceArea || !this.seamRouter) {
        // Same area (or a world with no seams): direct delivery
        listener.onNoteCaptured(noteEvent);
        return;
      }

      // Listener-aware routing: a linked pair is ONE door with two ears, so
      // the router waives the leak (and the local leg) when the listener is
      // itself a face of the door the sound crosses.
      const throughDoor = this.seamRouter(noteEvent, sourceArea, listenerArea, listener);
      if (throughDoor) {
        listener.onNoteCaptured(throughDoor);
      }
    });
  }

  /**
   * Group captured notes into ONSETS: notes heard together (within
   * CHORD_SPREAD_BEATS of a group's first note) are one onset, a chord when
   * there are several. Each group's `beat` is its first note's, on the
   * listener's own count (beats since `startTime`) — NOT snapped to any
   * grid: matching compares onsets with each other (core/phraseMatching),
   * so where the count's beats fall relative to the performance doesn't
   * matter. (Snapping to a fixed 16th grid split a chord whose two sources
   * landed either side of a grid line, 2026-11-24.) A note event may carry
   * `durationBeats` (how long it sounds — a tied note's whole held length)
   * and `dotted`; matching reads either (noteBeats).
   * @param {Array} capturedNotes - Array of note events
   * @param {number} startTime - When listening started
   * @param {number} tempo - Tempo in BPM
   * @returns {Array<{beat: number, notes: Array}>} sorted by beat
   */
  static groupNotesByBeat(capturedNotes, startTime, tempo) {
    if (capturedNotes.length === 0) return [];

    // A tie continuation ('continue' / 'stop') is a held note, not a strike:
    // a tied pair is heard as ONE note (core/SongMatcher). A source that
    // reports one event per tied note keeps only the first.
    const struck = capturedNotes.some(isTiedOn)
      ? capturedNotes.filter((note) => !isTiedOn(note))
      : capturedNotes;
    const msPerBeat = 60000 / tempo;
    const timed = struck
      .map((note) => ({ ...note, beat: (note.timestamp - startTime) / msPerBeat }))
      .sort((a, b) => a.beat - b.beat);
    const groups = [];
    let current = null;
    for (const note of timed) {
      if (current && note.beat - current.beat <= CHORD_SPREAD_BEATS) {
        current.notes.push(note);
      } else {
        current = { beat: note.beat, notes: [note] };
        groups.push(current);
      }
    }
    return groups;
  }

  /**
   * Process captured notes into song format (grouped into onsets)
   * @param {Array} capturedNotes - Array of note events
   * @param {number} startTime - When listening started
   * @param {number} tempo - Tempo in BPM
   * @returns {Array} Processed song data
   */
  static processCapturedNotes(capturedNotes, startTime, tempo) {
    return this.groupNotesByBeat(capturedNotes, startTime, tempo).map(({ notes }) => {
      if (notes.length === 1) {
        return { pitch: notes[0].pitch, length: notes[0].length };
      }
      return notes.map((note) => ({ pitch: note.pitch, length: note.length }));
    });
  }

  /**
   * Clear all listeners
   */
  static clear() {
    this.listeners = [];
  }
}

export default ListeningManager;
