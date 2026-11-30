/**
 * HistoryPanel
 *
 * The open puzzle's revisions in the sidebar, newest first: each the state
 * the puzzle had before an autosave (one kept per ten minutes of editing), a
 * delete, an import or a restore replaced it (server/puzzleStore.js).
 * Clicking one hands it to `onRestore`, which EditorApp makes an ordinary
 * undoable change. Presentation only: EditorApp says when to re-read (after
 * each write lands, and when another puzzle opens). A restore's result line
 * ("Restored 14:05 — ⌘Z to undo") stays through those reads until the next
 * edit (`clearNote`) or another puzzle.
 *
 * Hides itself when the revisions endpoint is unreachable on its first read
 * (a build with no dev server behind it).
 */
import { listRevisions } from 'editor/io/repoPersistence';

const REASONS = {
  save: 'autosave',
  delete: 'before delete',
  restore: 'before restore',
  import: 'before import',
};

/** "14:05" today, else "Nov 28 14:05" (a past year adds it). */
export function revisionTime(ms, now = new Date()) {
  const date = new Date(ms);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${day} ${time}`;
}

export default class HistoryPanel {
  /**
   * @param {HTMLElement} container - #history-panel
   * @param {object} options
   * @param {() => string} options.getPuzzleId - the open puzzle's id ('' if unsaved)
   * @param {(revision: object) => Promise} options.onRestore - restore a revision
   */
  constructor(container, { getPuzzleId, onRestore }) {
    this._container = container;
    this._getPuzzleId = getPuzzleId;
    this._onRestore = onRestore;
    this._busy = false;
    this._everConnected = false;
    this._refreshing = null; // the read in flight
    this._refreshAgain = false;
    this._note = null; // { text, isError, id } shown in place of the status line
    this._defaultStatus = '';
    this._render();
    this.refresh();
  }

  _render() {
    this._container.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'panel-section history-panel';

    const title = document.createElement('div');
    title.className = 'panel-title';
    title.textContent = 'History';
    wrapper.appendChild(title);

    this._list = document.createElement('div');
    this._list.className = 'history-list';
    wrapper.appendChild(this._list);

    this._statusEl = document.createElement('div');
    this._statusEl.className = 'save-status history-status';
    wrapper.appendChild(this._statusEl);

    this._container.appendChild(wrapper);
  }

  /** Set the line under the list; `isError` styles it as a failure. */
  setStatus(text, isError = false) {
    this._statusEl.textContent = text;
    this._statusEl.classList.toggle('history-error', isError);
  }

  /** A result that stays up through re-reads of this puzzle's history. */
  _showNote(text, isError = false) {
    this._note = { text, isError, id: this._getPuzzleId() };
    this.setStatus(text, isError);
  }

  /** Take a restore's result down (an edit since makes it stale). */
  clearNote() {
    if (!this._note) return;
    this._note = null;
    this._statusEl.textContent = this._defaultStatus;
    this._statusEl.classList.remove('history-error');
  }

  /**
   * Re-read the open puzzle's revisions. One read at a time: calls made while
   * one is in flight share one trailing read, which starts after them.
   */
  refresh() {
    if (this._refreshing) {
      this._refreshAgain = true;
      return this._refreshing;
    }
    this._refreshing = (async () => {
      try {
        do {
          this._refreshAgain = false;
          // eslint-disable-next-line no-await-in-loop -- the reads are serial by design
          await this._read();
        } while (this._refreshAgain);
      } finally {
        this._refreshing = null;
      }
    })();
    return this._refreshing;
  }

  async _read() {
    const id = this._getPuzzleId();
    if (!id) {
      this._show(id, []);
      return;
    }
    let revisions;
    try {
      revisions = await listRevisions(id);
    } catch (err) {
      if (this._everConnected) this._showNote(err.message || String(err), true);
      else this._container.style.display = 'none';
      return;
    }
    this._everConnected = true;
    this._container.style.display = '';
    // The puzzle changed while the read was out: the next read shows it
    if (id === this._getPuzzleId()) this._show(id, revisions);
  }

  _show(id, revisions) {
    this._list.innerHTML = '';
    for (const revision of revisions) {
      const btn = document.createElement('button');
      btn.className = 'toolbar-btn history-item';
      btn.dataset.revision = revision.id;
      btn.disabled = this._busy;
      const name = revision.name && revision.name !== id ? ` · ${revision.name}` : '';
      btn.textContent = `${revisionTime(revision.createdAt)} · ${
        REASONS[revision.reason] || revision.reason
      }${name}`;
      btn.title = 'Restore this version (⌘Z undoes it)';
      btn.onclick = () => this._restore(revision);
      this._list.appendChild(btn);
    }
    if (!id) this._defaultStatus = 'Not saved yet';
    else if (!revisions.length) this._defaultStatus = 'No earlier versions yet';
    else this._defaultStatus = '';
    if (this._note && this._note.id !== id) this._note = null;
    if (this._note) this.setStatus(this._note.text, this._note.isError);
    else this.setStatus(this._defaultStatus);
  }

  async _restore(revision) {
    if (this._busy) return;
    this._setBusy(true);
    try {
      await this._onRestore(revision);
      this._showNote(`Restored ${revisionTime(revision.createdAt)} — ⌘Z to undo`);
      await this.refresh();
    } catch (err) {
      this._showNote(err.message || String(err), true);
    } finally {
      this._setBusy(false);
    }
  }

  _setBusy(busy) {
    this._busy = busy;
    this._list.querySelectorAll('button').forEach((btn) => {
      btn.disabled = busy;
    });
  }
}
