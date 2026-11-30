/**
 * SyncWarning
 *
 * A dismissible banner over the viewport while the dev server can't back the
 * puzzle database up to the Pi (GET /api/sync, server/backupSync.js): the
 * edits are safe in data/puzzles.db, only the off-machine copy is behind.
 * It reads the status every POLL_MS (and on `refresh()`), so it goes up a
 * few seconds after a failed sync and comes down after the server's own
 * retry succeeds. Dismissed, it stays down until a sync succeeds and a new
 * one fails (the server counts failure episodes: `failure`).
 *
 * Shows nothing when the endpoint is unreachable (no dev server) or the
 * backup is off.
 */
import { backupStatus } from 'editor/io/repoPersistence';

export const POLL_MS = 5000;

export default class SyncWarning {
  /** @param {HTMLElement} parent - where the banner goes (the viewport) */
  constructor(parent) {
    this._dismissed = null; // the failure episode dismissed
    this._status = null;
    this._timer = null;
    this._disposed = false;

    this._el = document.createElement('div');
    this._el.className = 'sync-warning';
    this._el.setAttribute('role', 'alert');
    this._el.style.display = 'none';
    this._text = document.createElement('span');
    this._text.className = 'sync-warning-text';
    this._el.appendChild(this._text);
    const close = document.createElement('button');
    close.className = 'sync-warning-dismiss';
    close.textContent = '×';
    close.title = 'Dismiss (it comes back if a later backup fails)';
    close.onclick = () => this.dismiss();
    this._el.appendChild(close);
    parent.appendChild(this._el);

    this._poll();
  }

  /** Whether the banner is up. */
  get visible() {
    return this._el.style.display !== 'none';
  }

  /** Read the status now. */
  async refresh() {
    try {
      this._status = await backupStatus();
    } catch {
      this._status = null; // no dev server behind the page
    }
    this._show();
  }

  dismiss() {
    if (this._status) this._dismissed = this._status.failure;
    this._show();
  }

  _show() {
    const status = this._status;
    const failing = Boolean(status && status.enabled && status.state === 'failed');
    const up = failing && status.failure !== this._dismissed;
    if (up) {
      const reason = status.error ? ` (${status.error})` : '';
      this._text.textContent = `Couldn't back up puzzles to the Pi — edits are saved locally.${reason}`;
    }
    this._el.style.display = up ? '' : 'none';
  }

  /** One read, then the next POLL_MS after it settles (never two at once). */
  async _poll() {
    await this.refresh();
    if (this._disposed) return;
    this._timer = setTimeout(() => this._poll(), POLL_MS);
  }

  dispose() {
    this._disposed = true;
    clearTimeout(this._timer);
    this._el.remove();
  }
}
