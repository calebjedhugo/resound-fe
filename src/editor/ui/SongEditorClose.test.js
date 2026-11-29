/**
 * @jest-environment jsdom
 */

/**
 * The song editor's undo, and what closing it does to the level's history
 * and to the song: driven through SongEditorModal's public API (keys, the
 * pad's actions, its buttons) over a real EditorPuzzleModel + UndoManager.
 *
 * - ⌘Z / ⇧⌘Z reach the modal wherever the keyboard focus is.
 * - Closing folds the opening's edits into ONE level step.
 * - Closing a song that changed completes each staff's last measure with
 *   rests (by convention, beat-aligned), a level step of its own.
 */
import EditorPuzzleModel from 'editor/model/EditorPuzzleModel';
import UndoManager from 'editor/model/UndoManager';
import SongEditorModal from 'editor/ui/SongEditorModal';

const q = (pitch = 'C4') => ({ pitch, length: '1/4' });
const R = (length, dotted) => (dotted ? { length, dotted } : { length });

describe('Closing the song editor, and undo in it', () => {
  let root;
  let undoManager;
  let modal;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
    undoManager = new UndoManager(new EditorPuzzleModel());
    modal = new SongEditorModal(root, undoManager);
  });

  afterEach(() => {
    modal.dispose();
    root.remove();
  });

  const song = (id) => undoManager.getEntity(id).data.song;
  const staff = () => root.querySelector('.notation-staff');
  const keyOn = (target, key, extra = {}) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
    );

  function openGate(entries, timeSignature) {
    if (timeSignature !== undefined) undoManager.setMetadata({ timeSignature });
    const id = undoManager.addEntity('gate', 5, 0, 3, { song: entries });
    modal.open(id);
    return id;
  }

  /**
   * `written` as the song when the editor closes, written in it: it opens
   * with one more note at the end, which □ □ takes off (note → rest → gone).
   */
  function closeHaving(written, timeSignature) {
    const id = openGate([...written, q('G5')], timeSignature);
    modal.padAction('erase');
    modal.padAction('erase');
    expect(song(id)).toEqual(written);
    modal.close();
    return song(id);
  }

  describe('undo', () => {
    it('⌘Z / ⇧⌘Z work with the keyboard focus nowhere (a click on the modal frame)', () => {
      const id = openGate([q()]);
      keyOn(staff(), 'Enter'); // a second C4
      expect(song(id)).toHaveLength(2);
      staff().blur();
      expect(document.activeElement).toBe(document.body);

      keyOn(document.body, 'z', { metaKey: true });
      expect(song(id)).toEqual([q()]);
      jest.advanceTimersByTime(16);
      expect(staff().querySelectorAll('[data-voice-id="v0"] .note')).toHaveLength(1);

      keyOn(document.body, 'z', { metaKey: true, shiftKey: true });
      expect(song(id)).toHaveLength(2);

      // A text field keeps its own ⌘Z
      const field = document.createElement('input');
      document.body.appendChild(field);
      keyOn(field, 'z', { metaKey: true });
      expect(song(id)).toHaveLength(2);
      field.remove();
    });

    it('says so when there is nothing of this opening to undo', () => {
      openGate([q()]);
      keyOn(staff(), 'z', { metaKey: true });
      expect(modal.notationEditor.status).toMatch(/Nothing to undo since this song opened/);
    });

    // (unmetered: closing adds no rests, so the history holds only the edits)
    it('closing leaves ONE level step for everything this opening did', () => {
      const id = openGate([R('1/1')], null);
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      const written = song(id);
      expect(written).toHaveLength(5);
      modal.close();

      undoManager.undo();
      expect(song(id)).toEqual([R('1/1')]);
      expect(undoManager.getEntity(id)).toBeTruthy(); // the gate's own creation is the next step
      undoManager.redo();
      expect(song(id)).toEqual(written);
      expect(undoManager.canRedo()).toBe(false);
    });

    it('what was undone in it folds into one redo, to the furthest it went', () => {
      const id = openGate([R('1/1')], null);
      ['Enter', 'Enter', 'Enter'].forEach((k) => keyOn(staff(), k));
      const furthest = song(id);
      keyOn(staff(), 'z', { metaKey: true });
      keyOn(staff(), 'z', { metaKey: true });
      const left = song(id);
      modal.close();

      undoManager.undo();
      expect(song(id)).toEqual([R('1/1')]);
      undoManager.redo();
      expect(song(id)).toEqual(left);
      undoManager.redo();
      expect(song(id)).toEqual(furthest);
    });
  });

  describe('the last measure filled with rests', () => {
    it('every way it closes (Done, ×, Esc, ○, a click outside, another song opened)', () => {
      const closes = [
        () => root.querySelector('.song-done-btn').click(),
        () => root.querySelector('.song-modal-close').click(),
        () => keyOn(document.body, 'Escape'),
        () => modal.padAction('close'),
        () => {
          const backdrop = root.querySelector('.song-modal-backdrop');
          backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        },
        () => modal.open(undoManager.addEntity('gate', 9, 0, 9, { song: [] })),
      ];
      closes.forEach((close) => {
        const id = undoManager.addEntity('gate', 5, 0, 3, { song: [] });
        modal.open(id);
        keyOn(staff(), 'Enter'); // a quarter note at the pitch cursor
        close();
        expect(song(id)).toHaveLength(3);
        expect(song(id).slice(1)).toEqual([R('1/4'), R('1/2')]);
      });
    });

    it.each([
      ['4/4, one beat: a quarter, then a half on beat 3', [4, 4], [q()], [R('1/4'), R('1/2')]],
      ['4/4, three beats: a quarter', [4, 4], [q(), q(), q()], [R('1/4')]],
      [
        '4/4, an eighth: the beat completed, then beat 2, then the half bar',
        [4, 4],
        [{ pitch: 'C4', length: '1/8' }],
        [R('1/8'), R('1/4'), R('1/2')],
      ],
      [
        '4/4, a 16th',
        [4, 4],
        [{ pitch: 'C4', length: '1/16' }],
        [R('1/16'), R('1/8'), R('1/4'), R('1/2')],
      ],
      [
        '4/4, a dotted quarter',
        [4, 4],
        [{ pitch: 'C4', length: '1/4', dotted: true }],
        [R('1/8'), R('1/2')],
      ],
      ['3/4, one beat: two quarters (no half on beat 2)', [3, 4], [q()], [R('1/4'), R('1/4')]],
      ['2/4, a second measure begun', [2, 4], [q(), q(), q()], [R('1/4')]],
      ['2/2, a quarter: the beat, then the second half', [2, 2], [q()], [R('1/4'), R('1/2')]],
      [
        '6/8, an eighth: a quarter, then a dotted quarter',
        [6, 8],
        [{ pitch: 'C4', length: '1/8' }],
        [R('1/4'), R('1/4', true)],
      ],
      [
        '6/8, a quarter: an eighth, then a dotted quarter',
        [6, 8],
        [q()],
        [R('1/8'), R('1/4', true)],
      ],
      [
        '12/8, one beat: a dotted quarter, then a dotted half on the half bar',
        [12, 8],
        [{ pitch: 'C4', length: '1/4', dotted: true }],
        [R('1/4', true), R('1/2', true)],
      ],
      ['3/8, an eighth: a quarter', [3, 8], [{ pitch: 'C4', length: '1/8' }], [R('1/4')]],
      ['a chord is one duration', [4, 4], [[q('C4'), q('E4')]], [R('1/4'), R('1/2')]],
    ])('%s', (_, timeSignature, written, rests) => {
      expect(closeHaving(written, timeSignature)).toEqual([...written, ...rests]);
    });

    it('only a short last measure: a whole one, an unmetered level and an empty song stay', () => {
      expect(closeHaving([q(), q(), q()], [4, 4])).toEqual([q(), q(), q(), R('1/4')]);
      expect(closeHaving([q(), q(), q(), q()], [4, 4])).toEqual([q(), q(), q(), q()]);
      expect(closeHaving([q()], null)).toEqual([q()]);
      expect(closeHaving([], [4, 4])).toEqual([]);
    });

    it('a creature song too, in the level’s time signature (4/4 unless set)', () => {
      const id = undoManager.addEntity('creature', 5, 0, 3, { song: [], interval: 8 });
      modal.open(id);
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      modal.close();
      expect(song(id).slice(3)).toEqual([R('1/4')]);
    });

    it('each staff of a grand staff on its own; an empty staff stays empty', () => {
      const grand = (bass) =>
        undoManager.addEntity('gate', 5, 0, 3, {
          song: {
            voices: [
              { id: 'treble', notes: [q('E4'), q('G5')] },
              { id: 'bass', notes: bass },
            ],
          },
          staffGroups: [{ type: 'brace', voiceIds: ['treble', 'bass'] }],
        });
      const voicesAfter = (id) => {
        modal.open(id);
        modal.padAction('erase'); // the treble's G5 -> a rest
        modal.padAction('erase'); // -> gone
        modal.close();
        return Object.fromEntries(song(id).voices.map((v) => [v.id, v.notes]));
      };
      const both = voicesAfter(grand([{ pitch: 'C3', length: '1/2' }]));
      expect(both.treble).toEqual([q('E4'), R('1/4'), R('1/2')]);
      expect(both.bass).toEqual([{ pitch: 'C3', length: '1/2' }, R('1/2')]);
      const trebleOnly = voicesAfter(grand([]));
      expect(trebleOnly.treble).toEqual([q('E4'), R('1/4'), R('1/2')]);
      expect(trebleOnly.bass ?? []).toEqual([]);
    });

    it('not when the song was only looked at, or its edits all undone', () => {
      const id = openGate([q()]);
      modal.close();
      expect(song(id)).toEqual([q()]);

      modal.open(id);
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'z', { metaKey: true });
      modal.close();
      expect(song(id)).toEqual([q()]);

      modal.open(id); // a song written in: filled
      keyOn(staff(), 'Enter');
      modal.close();
      expect(song(id).slice(2)).toEqual([R('1/2')]);
    });

    it('is its own level step: the level’s ⌘Z takes the rests off, then the session', () => {
      const id = openGate([R('1/1')]);
      keyOn(staff(), 'Enter');
      keyOn(staff(), 'Enter');
      const written = song(id);
      modal.close();
      expect(song(id)).toEqual([...written, R('1/2')]);

      undoManager.undo();
      expect(song(id)).toEqual(written);
      undoManager.undo();
      expect(song(id)).toEqual([R('1/1')]);
    });
  });
});
