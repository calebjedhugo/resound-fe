import gameState from 'core/GameState';
import HintMemory from 'core/HintMemory';
import { TAPE_SLOT_CAP } from 'core/constants';

/**
 * Tape - the slot strip: exactly the creatures the player carries, one slot
 * each (core/AbsorbManager; ruled 2026-12-27, no empty slots, nothing for the
 * player to make or manage).
 *
 *   - R absorbs a creature into a NEW slot at the end, the cursor on it
 *   - Space releases the cursor slot's creature, and its slot goes with it
 *   - ArrowLeft / ArrowRight only choose which one Space lets out
 */
class Tape {
  /** Move the cursor left (no wraparound). */
  static left() {
    this._moveCursor(gameState.player.activeSlot - 1);
  }

  /** Move the cursor right (no wraparound). */
  static right() {
    this._moveCursor(gameState.player.activeSlot + 1);
  }

  static _moveCursor(slot) {
    const { player } = gameState;
    if (slot < 0 || slot >= player.inventory.length) return;
    player.activeSlot = slot;
    // The ←/→ hint (ui/KeyHints) has done its work
    HintMemory.retire('cursor');
  }

  /** Is there room for one more (TAPE_SLOT_CAP)? */
  static hasRoom() {
    return gameState.player.inventory.length < TAPE_SLOT_CAP;
  }

  /** A creature taken: a new slot at the end, the cursor on it. */
  static add(held) {
    const { player } = gameState;
    player.inventory.push(held);
    player.activeSlot = player.inventory.length - 1;
  }

  /**
   * The cursor slot's creature let out: its slot goes, and the cursor stays
   * put, on the one that followed it (or, after the last, the one before).
   */
  static removeActive() {
    const { player } = gameState;
    player.inventory.splice(player.activeSlot, 1);
    player.activeSlot = Math.max(0, Math.min(player.activeSlot, player.inventory.length - 1));
  }
}

export default Tape;
