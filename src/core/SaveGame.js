/**
 * SaveGame - shut down and pick up where you left off. One save per WORLD
 * (keyed by the puzzle it was entered at), in localStorage, written by itself
 * as the world is played (tick, main.js) and on pause, on leaving and on
 * closing the page.
 *
 * What a save holds is what the world already remembers of an area it prunes
 * (core/WorldMemory), for every area, plus the player: where they stand and
 * look, the strip, the active waystone, the hints learned, and the musical
 * clock's beat, so every creature goes on in its phase.
 * NOT kept: a song partway through being heard (a gate starts listening
 * afresh, as after a prune), and a DEPLOYED waystone gate (its waystone stays
 * active: G deploys it again).
 *
 * Levels may be edited under a save: an entity's state is given back only to
 * the same entity (WorldMemory's signatures), wherever it is in the list now.
 */
import gameState from 'core/GameState';
import WorldMemory from 'core/WorldMemory';
import HintMemory from 'core/HintMemory';
import PortalManager from 'core/PortalManager';
import CameraController from 'core/CameraController';

const VERSION = 1;
const PREFIX = 'resound-save:';
// The save a Start Over (or one that failed to load) left behind, per world
const ASIDE_PREFIX = 'resound-save-aside:';
const AUTOSAVE_S = 10;
// The last saves in memory, for a bug report: how the world got here
const RECENT_KEPT = 6;

const plain = (value) => JSON.parse(JSON.stringify(value));

const whenIdle = (fn) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 1000 });
  else setTimeout(fn, 0);
};

class SaveGame {
  constructor() {
    this._entry = null; // { id, name } of the world being saved, or null
    this._sinceSave = 0; // seconds played since the last save
    this._queued = false;
    this._recent = [];
    /** The last write failed (storage full or blocked): its message, or null. */
    this.error = null;
    /** Dev builds: handed each save's text too (main.js). */
    this.onSaved = null;
  }

  /** Save the world just entered, from now on, as `puzzle`'s. */
  begin(puzzle) {
    this._entry = { id: puzzle.id, name: puzzle.name || puzzle.id };
    this._sinceSave = 0;
    this._recent = [];
    this.error = null;
  }

  /** The world is being left: nothing more is saved. */
  end() {
    this._entry = null;
    this._sinceSave = 0;
  }

  /** Is the world being played one that is saved? */
  get active() {
    return this._entry !== null;
  }

  /** The world's saves of the last minute or so, oldest first. */
  get recent() {
    return this._recent.map((text) => JSON.parse(text));
  }

  /** The world as it is now, as plain JSON; null when none is loaded. */
  capture() {
    const { player, musicalClock, activeWaystone, activeArea } = gameState;
    if (!activeArea || !activeArea.puzzle || !musicalClock) return null;
    const entry = this._entry || { id: activeArea.id, name: activeArea.puzzle.name };
    return plain({
      version: VERSION,
      savedAt: Date.now(),
      entryId: entry.id,
      entryName: entry.name,
      areaId: activeArea.id,
      areaName: activeArea.puzzle.name || activeArea.id,
      beat: musicalClock.getCurrentBeat(),
      tempo: musicalClock.tempo,
      entryTempo: musicalClock.entryTempo,
      player: {
        position: player.position,
        elevation: player.elevation,
        view: CameraController.getView(gameState),
        inventory: player.inventory,
        activeSlot: player.activeSlot,
        insideDoor: PortalManager.occupiedDoor(),
        doorSide: PortalManager.doorwayState()?.side ?? null,
        doorCrossed: PortalManager.doorwayState()?.crossed ?? true,
      },
      activeWaystone,
      hints: HintMemory.performed(),
      memory: WorldMemory.save(PortalManager.loadedAreas()),
    });
  }

  /** Every frame the world is played: save every AUTOSAVE_S, in idle time. */
  tick(deltaTime) {
    if (!this._entry) return;
    this._sinceSave += deltaTime;
    if (this._sinceSave < AUTOSAVE_S || this._queued) return;
    this._queued = true;
    whenIdle(() => {
      this._queued = false;
      this.save();
    });
  }

  /**
   * Save now, if anything was played since the last save (a second window
   * left standing never overwrites the one being played).
   * @returns {boolean} whether the world is safely saved
   */
  save() {
    if (!this._entry) return false;
    if (this._sinceSave === 0) return this.error === null;
    const state = this.capture();
    if (!state) return false;
    const text = JSON.stringify(state);
    this._recent.push(text);
    if (this._recent.length > RECENT_KEPT) this._recent.shift();
    this._sinceSave = 0;
    if (this.onSaved) this.onSaved(text);
    try {
      localStorage.setItem(PREFIX + this._entry.id, text);
      this.error = null;
    } catch (error) {
      console.error('Error saving the game:', error);
      this.error = error.message;
    }
    return this.error === null;
  }

  /** @returns {?object} the save of the world entered at `entryId` */
  load(entryId) {
    try {
      const state = JSON.parse(localStorage.getItem(PREFIX + entryId));
      return state && state.version === VERSION ? state : null;
    } catch {
      return null;
    }
  }

  /** Every saved world, the last played first. */
  list() {
    const saves = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        const state = key.startsWith(PREFIX) ? this.load(key.slice(PREFIX.length)) : null;
        if (state) saves.push(state);
      }
    } catch {
      return [];
    }
    return saves.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** The world starts over: its save is kept aside (one per world). */
  setAside(entryId) {
    try {
      const text = localStorage.getItem(PREFIX + entryId);
      if (text) localStorage.setItem(ASIDE_PREFIX + entryId, text);
      localStorage.removeItem(PREFIX + entryId);
    } catch (error) {
      console.error('Error setting a save aside:', error);
    }
  }
}

export default new SaveGame();
