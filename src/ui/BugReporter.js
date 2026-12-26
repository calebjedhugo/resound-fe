/**
 * BugReporter - "something is wrong HERE" (dev builds: main.js imports it).
 *
 * B in play or in the pause menu (or the pause menu's entry) takes the next
 * frame's picture and the world as it is at that moment, holds the world
 * still, and asks what went wrong. Sent, the dev server writes it into
 * data/bug-reports/ (server/bugReports.js): the words, the picture, and a
 * snapshot whose `world` is a saved game (core/SaveGame), so
 * `__resoundDebug.resume(snapshot.world)` stands where the player stood. The
 * snapshot also has the world's saves of the last minute, the last notes and
 * events (core/EventLog), keys pressed and errors logged.
 *
 * While its dialog is up it has the keyboard to itself. A report that can't
 * be written keeps the dialog, and the words in it.
 */
import gameState from 'core/GameState';
import SaveGame from 'core/SaveGame';
import EventLog from 'core/EventLog';
import PortalManager from 'core/PortalManager';
import AbsorbManager from 'core/AbsorbManager';
import showToast from 'ui/Toast';

const MAX_KEYS = 200;
const MAX_ERRORS = 30;

/** What a save leaves out: each loaded gate and creature as it is this frame. */
function describeAreas() {
  return PortalManager.loadedAreas().map((area) => ({
    id: area.id,
    active: area === gameState.activeArea,
    gates: area.entityManager.getByType('gate').map((gate) => ({
      id: gate.gateId || gate.id,
      position: gate.position,
      mode: gate.mode,
      isOpen: gate.isOpen,
      alwaysOpen: gate.alwaysOpen,
      solveProgress: gate.solveProgress,
      lockoutGlow: gate.lockoutGlow,
      missing: gate.saveState().missing,
      heard: gate.capturedNotes.map(({ pitch, length, timestamp }) => ({
        pitch,
        length,
        timestamp,
      })),
    })),
    creatures: area.entityManager.getByType('creature').map((creature) => ({
      id: creature.id,
      song: creature.song,
      position: creature.position,
      elevation: creature.elevation,
      velocity: creature.velocity,
      nextSingBeat: creature.nextSingBeat,
      sounding: creature.isSounding(),
      hushed: creature.hushed,
      held: creature.held,
      inReach: creature.isAbsorbable,
      released: Boolean(creature.releasedAs),
    })),
  }));
}

class BugReporter {
  /**
   * @param {object} world
   * @param {Function} world.pause
   * @param {Function} world.resume
   */
  constructor({ pause, resume }) {
    this._pause = pause;
    this._resume = resume;
    this._wanted = false; // take the next frame
    this._report = null; // what was taken, while the dialog is up
    this._wasPlaying = false;
    this._sending = false;
    this.element = null;
    this._keys = [];
    this._errors = [];
    // Before every other key listener: nothing else hears a word typed here
    this._onKey = (event) => this._handleKey(event);
    window.addEventListener('keydown', this._onKey, true);
    window.addEventListener('keyup', this._onKey, true);
    window.addEventListener('error', (event) => this._noteError(event.message));
    window.addEventListener('unhandledrejection', (event) => this._noteError(event.reason));
    const { error } = console;
    console.error = (...args) => {
      this._noteError(...args);
      error.apply(console, args);
    };
  }

  /** Take the next frame, then ask. */
  open() {
    if (this.element || !gameState.activeArea) return;
    this._wanted = true;
  }

  /** The frame is drawn: its pixels can still be read (main.js render). */
  afterRender(renderer) {
    if (!this._wanted) return;
    this._wanted = false;
    if (!gameState.activeArea) return;
    this._report = {
      screenshot: renderer.domElement.toDataURL('image/png'),
      snapshot: this._snapshot(renderer),
    };
    this._wasPlaying = gameState.mode === 'PLAYING';
    // A key held now comes up in the dialog, unheard by the world
    Object.keys(gameState.input.keys).forEach((key) => {
      gameState.input.keys[key] = false;
    });
    this._pause();
    this._show();
  }

  _snapshot(renderer) {
    const { width, height } = renderer.domElement;
    return {
      at: new Date().toISOString(),
      url: window.location.href,
      mode: gameState.mode,
      canvas: { width, height },
      userAgent: navigator.userAgent,
      pole: AbsorbManager.kind,
      world: SaveGame.capture(),
      areas: describeAreas(),
      earlier: SaveGame.recent,
      ...EventLog.read(),
      keys: [...this._keys],
      errors: [...this._errors],
    };
  }

  _show() {
    this.element = document.createElement('div');
    this.element.id = 'bug-report';
    this.element.innerHTML = `
      <div class="bug-report-panel">
        <h2>What went wrong?</h2>
        <img alt="The game at the moment you reported">
        <textarea rows="4" placeholder="What you did, what happened, what you expected"></textarea>
        <p class="bug-report-status">The game is saved with your report, exactly as it is now.</p>
        <div class="bug-report-buttons">
          <button class="menu-button" data-send>Send (Cmd+Enter)</button>
          <button class="menu-button" data-cancel>Cancel (Esc)</button>
        </div>
      </div>`;
    this.element.querySelector('img').src = this._report.screenshot;
    this.element.querySelector('[data-send]').addEventListener('click', () => this.send());
    this.element.querySelector('[data-cancel]').addEventListener('click', () => this.close());
    document.body.appendChild(this.element);
    this.element.querySelector('textarea').focus();
  }

  async send() {
    if (this._sending || !this.element) return;
    this._sending = true;
    const status = this.element.querySelector('.bug-report-status');
    status.textContent = 'Sending...';
    try {
      const response = await fetch('/api/bug-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          note: this.element.querySelector('textarea').value,
          ...this._report,
        }),
      });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error || response.statusText);
      this.close();
      showToast(`Bug report saved: ${answer.folder}`, { type: 'success', duration: 6000 });
    } catch (error) {
      status.textContent = `NOT saved (${error.message}). Is the dev server running? Your text is still here: try again.`;
    } finally {
      this._sending = false;
    }
  }

  /** Back to where B was pressed: play goes on, or the pause menu. */
  close() {
    if (!this.element) return;
    this.element.remove();
    this.element = null;
    this._report = null;
    if (this._wasPlaying) this._resume();
  }

  _handleKey(event) {
    const down = event.type === 'keydown';
    if (!this.element) {
      if (!down || event.repeat) return;
      this._keys.push({ at: Date.now(), code: event.code });
      if (this._keys.length > MAX_KEYS) this._keys.shift();
      const inWorld = gameState.mode === 'PLAYING' || gameState.mode === 'PAUSED';
      const plainB = event.code === 'KeyB' && !event.metaKey && !event.ctrlKey && !event.altKey;
      // Behind the start gate a key only wakes the world
      if (plainB && inWorld && !document.getElementById('start-gate')) {
        event.preventDefault();
        this.open();
      }
      return;
    }
    event.stopImmediatePropagation();
    if (!down || event.repeat) return;
    if (event.code === 'Escape' || (event.fromGamepad && event.code === 'KeyC')) {
      event.preventDefault();
      this.close();
    } else if (event.code === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.send();
    }
  }

  _noteError(...args) {
    const text = args.map((a) => (a && a.stack ? a.stack : String(a))).join(' ');
    this._errors.push({ at: Date.now(), text: text.slice(0, 2000) });
    if (this._errors.length > MAX_ERRORS) this._errors.shift();
  }
}

export default BugReporter;
