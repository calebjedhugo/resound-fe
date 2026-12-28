import gameState from 'core/GameState';
import AbsorbManager from 'core/AbsorbManager';
import { onSlotFlash } from 'ui/slotFlash';

const SLOT_PX = 50;
const MARK_PX = 32;

/**
 * How many notes a held creature's song has, as heard: single notes and
 * chords, never rests, and never a note only tied on from the one before
 * (a tie's `continue` / `stop` — the same sound held).
 */
const strikes = (note) =>
  Boolean(note && note.pitch) && note.tie !== 'continue' && note.tie !== 'stop';
const isSounding = (entry) => (Array.isArray(entry) ? entry.some(strikes) : strikes(entry));
const noteCount = (spec) =>
  spec && Array.isArray(spec.song) ? spec.song.filter(isSounding).length : 0;

/**
 * InventoryUI - the slot strip in the bottom-right corner: one slot per
 * creature carried (core/Tape), showing it as a small glowing orb in its
 * colour with its song's note count; the cursor slot raised. Carrying none,
 * no slot at all. Above the cursor slot (or the bare corner), the REACH mark:
 * up while a creature is in the pole's reach (its ×N badge counts them),
 * pulsing red while the pole draws one in. Wordless feedback: a landing
 * creature pops its slot; the grey flash (ui/slotFlash) says nothing
 * happened, on the outline of a slot when there is none to flash.
 */
class InventoryUI {
  constructor() {
    this.container = null;
    this.inventorySlots = [];
    this.reachMark = null;
    this.creatureCount = null;
    this._creatureCountShown = null;
    this.absorbIndicator = null;
    this.init();
  }

  init() {
    this.container = document.createElement('div');
    this.container.id = 'inventory-ui';
    this.container.style.cssText = `
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 1000;
      font-family: monospace;
    `;

    this.createInventoryUI();
    this.createReachMark();
    document.body.appendChild(this.container);

    // Wordless feedback channel (see ui/slotFlash.js): grey = nothing there
    onSlotFlash((kind) => this.flashActiveSlot(kind));
  }

  /**
   * Pulse the cursor slot grey: R or Space found nothing to do. With nothing
   * carried, a slot's outline shows for the length of the pulse.
   */
  flashActiveSlot() {
    const held = this.inventorySlots[gameState.player.activeSlot];
    const slot = held || this.outline;
    if (!slot.animate) return;
    const ends = held ? {} : { opacity: 0 };
    const mid = held ? {} : { opacity: 1 };
    slot.animate(
      [
        { transform: 'scale(1)', ...ends },
        {
          transform: 'scale(0.85)',
          boxShadow: '0 0 16px rgba(170,170,170,0.8)',
          offset: 0.35,
          ...mid,
        },
        { transform: 'scale(1)', ...ends },
      ],
      { duration: 450 }
    );
  }

  createInventoryUI() {
    this.inventoryContainer = document.createElement('div');
    this.inventoryContainer.style.cssText = `
      display: flex;
      gap: 10px;
      position: relative;
      min-height: ${SLOT_PX}px;
    `;
    this._markSlot = null; // Slot the reach mark was last positioned over
    this.container.appendChild(this.inventoryContainer);

    this.outline = InventoryUI.createSlotElement();
    Object.assign(this.outline.style, {
      position: 'absolute',
      right: '0',
      bottom: '0',
      opacity: '0',
      pointerEvents: 'none',
    });
    this.container.appendChild(this.outline);
    this.syncSlots();
  }

  /** Build one slot element: the held creature's orb, and its note count. */
  static createSlotElement() {
    const slot = document.createElement('div');
    slot.style.cssText = `
      width: ${SLOT_PX}px;
      height: ${SLOT_PX}px;
      background: rgba(14, 18, 30, 0.88);
      border: 2px solid rgba(255, 255, 255, 0.3);
      border-radius: 4px;
      transition: border 0.2s, transform 0.2s, background 0.2s;
      position: relative;
    `;

    const orb = document.createElement('div');
    orb.style.cssText = `
      position: absolute;
      left: 50%;
      top: 50%;
      width: 26px;
      height: 26px;
      margin: -15px 0 0 -13px;
      border-radius: 50%;
      pointer-events: none;
    `;
    slot.appendChild(orb);
    slot.orbEl = orb;

    const countEl = document.createElement('div');
    countEl.style.cssText = `
      position: absolute;
      bottom: 2px;
      right: 4px;
      font-size: 13px;
      font-weight: bold;
      color: rgba(255, 255, 255, 0.95);
      text-shadow: 0 1px 2px rgba(0,0,0,0.8);
      pointer-events: none;
    `;
    slot.appendChild(countEl);
    slot.countEl = countEl;
    return slot;
  }

  /**
   * Mirror the strip in the DOM: a creature let out takes its slot with it
   * (the rest close up), and one that lands brings its own, which pops.
   */
  syncSlots() {
    const { inventory } = gameState.player;
    const slots = this.inventorySlots;
    if (slots.length === inventory.length && slots.every((s, i) => s.heldId === inventory[i].id)) {
      return;
    }
    const byId = new Map(slots.map((slot) => [slot.heldId, slot]));
    this.inventorySlots = inventory.map(({ id }) => {
      const slot = byId.get(id) || InventoryUI.createSlotElement();
      byId.delete(id);
      return slot;
    });
    byId.forEach((slot) => slot.remove());
    this.inventorySlots.forEach((slot, i) => {
      if (slot.heldId !== undefined) return;
      const { id, css } = inventory[i];
      slot.heldId = id;
      this.inventoryContainer.insertBefore(slot, this.inventoryContainer.children[i] || null);
      if (!slot.animate) return;
      slot.animate(
        [
          { transform: 'scale(1)' },
          { transform: 'scale(1.35)', boxShadow: `0 0 14px ${css}`, offset: 0.4 },
          { transform: 'scale(1.1)' },
        ],
        { duration: 500 }
      );
    });
    this._markSlot = null; // the slots moved: so does the reach mark
  }

  createReachMark() {
    // Positioned absolutely over the cursor slot's upper-right corner
    this.reachMark = document.createElement('div');
    this.reachMark.style.cssText = `
      position: absolute;
      width: ${MARK_PX}px;
      height: ${MARK_PX}px;
      opacity: 0;
      transition: opacity 0.3s, right 0.2s;
      top: ${-MARK_PX / 2}px;
      pointer-events: none;
    `;

    // Red pulsing disc behind the mark: the pole drawing a creature in
    this.absorbIndicator = document.createElement('div');
    this.absorbIndicator.style.cssText = `
      position: absolute;
      inset: 0;
      background: #ff2a2a;
      border-radius: 50%;
      opacity: 0;
      transition: opacity 0.2s;
      z-index: 1;
    `;

    // The mark: a pale glowing ring round a bright dot — the pole's tip,
    // a creature within its reach
    const mark = document.createElement('div');
    mark.style.cssText = `
      position: absolute;
      inset: 5px;
      border-radius: 50%;
      border: 2px solid rgba(220, 232, 255, 0.95);
      background: radial-gradient(circle, rgba(240,246,255,1) 0 18%, rgba(160,190,255,0.25) 30%, rgba(0,0,0,0.55) 62%);
      box-shadow: 0 0 8px rgba(190, 210, 255, 0.85);
      z-index: 2;
    `;
    this.markEl = mark;

    // Creature count badge (upper-left)
    this.creatureCount = document.createElement('div');
    this.creatureCount.style.cssText = `
      position: absolute;
      top: -8px;
      left: -8px;
      background: rgba(255, 255, 255, 0.9);
      color: black;
      min-width: 20px;
      height: 20px;
      border-radius: 50%;
      font-size: 12px;
      font-weight: bold;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0 4px;
      z-index: 3;
    `;
    this.creatureCount.textContent = '0';

    this.reachMark.appendChild(this.absorbIndicator);
    this.reachMark.appendChild(mark);
    this.reachMark.appendChild(this.creatureCount);
    this.container.appendChild(this.reachMark);

    const style = document.createElement('style');
    style.textContent = `
      @keyframes absorb-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.3; }
      }
    `;
    document.head.appendChild(style);
  }

  /** Call every frame. */
  update() {
    this.syncSlots();
    this.updateInventory();
    this.updateReachMark();
  }

  updateInventory() {
    const { inventory, activeSlot } = gameState.player;

    this.inventorySlots.forEach((slot, index) => {
      const isActive = index === activeSlot;
      const { spec, css } = inventory[index];
      const count = noteCount(spec);

      // This runs every frame; skip the DOM writes when the slot is unchanged
      const stateKey = `${isActive}|${css}|${count}`;
      if (slot._stateKey === stateKey) return;
      slot._stateKey = stateKey;
      slot.style.border = isActive
        ? '3px solid rgba(255, 255, 255, 0.9)'
        : '2px solid rgba(255, 255, 255, 0.3)';
      slot.style.transform = isActive ? 'scale(1.1)' : 'scale(1)';
      // The creature itself, glowing in its colour
      slot.orbEl.style.background = `radial-gradient(circle at 42% 38%, #fff 0 12%, ${css} 38%, transparent 72%)`;
      slot.orbEl.style.boxShadow = `0 0 10px ${css}`;
      slot.countEl.textContent = count;
    });
  }

  updateReachMark() {
    const count = gameState.absorb.inRange.length;
    const absorbing = AbsorbManager.kind === 'absorb';
    const { activeSlot } = gameState.player;

    if (count > 0 || absorbing) {
      this.reachMark.style.opacity = '1';
      // "×N" = creatures in reach (a bare number reads as a slot label).
      // Guarded: this runs every frame and the count rarely changes.
      if (count !== this._creatureCountShown) {
        this.creatureCount.textContent = `×${count}`;
        this.creatureCount.style.visibility = count > 0 ? 'visible' : 'hidden';
        this._creatureCountShown = count;
      }
      // Half in, half out of the cursor slot's upper-right corner.
      // Measured from the strip's right end, which never moves, so a slot
      // come or gone doesn't drag it; and only when the slots or the cursor
      // change (offsets force a layout pass)
      if (activeSlot !== this._markSlot) {
        const slotEl = this.inventorySlots[activeSlot];
        const fromRight = slotEl
          ? this.inventoryContainer.offsetWidth - slotEl.offsetLeft - SLOT_PX
          : 0;
        this.reachMark.style.right = `${fromRight - MARK_PX / 2}px`;
        this._markSlot = activeSlot;
      }
    } else {
      this.reachMark.style.opacity = '0';
    }

    if (absorbing !== this._absorbingShown) {
      this._absorbingShown = absorbing;
      this.absorbIndicator.style.opacity = absorbing ? '1' : '0';
      this.absorbIndicator.style.animation = absorbing ? 'absorb-pulse 0.5s infinite' : 'none';
    }
  }

  dispose() {
    if (this.container && this.container.parentNode) {
      this.container.parentNode.removeChild(this.container);
    }
  }
}

export default InventoryUI;
