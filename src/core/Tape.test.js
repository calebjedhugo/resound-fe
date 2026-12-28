/**
 * Tape tests — the slot strip: exactly the creatures carried, a slot each
 * (ruled 2026-12-27). What an absorb and a release do to it is covered
 * through the pole itself, in AbsorbManager.test.
 */
import gameState from 'core/GameState';
import Tape from 'core/Tape';

const held = (pitch) => ({ id: pitch, spec: { song: [{ pitch, length: '1/1' }] } });
const pitches = () => gameState.player.inventory.map(({ id }) => id);

beforeEach(() => {
  gameState.reset();
});

describe('The slot strip', () => {
  it('starts with no slot, and the arrows make none', () => {
    Tape.right();
    Tape.left();
    expect(gameState.player.inventory).toEqual([]);
    expect(gameState.player.activeSlot).toBe(0);
  });

  it('the arrows move the cursor among what is carried, stopping at the ends', () => {
    ['C4', 'E4'].forEach((pitch) => Tape.add(held(pitch)));
    expect(gameState.player.activeSlot).toBe(1);
    Tape.right();
    expect(gameState.player.activeSlot).toBe(1);
    expect(pitches()).toEqual(['C4', 'E4']);
    Tape.left();
    Tape.left();
    expect(gameState.player.activeSlot).toBe(0);
  });

  it('letting out the last in the row leaves the cursor on the one before, the only one, none', () => {
    ['C4', 'E4'].forEach((pitch) => Tape.add(held(pitch)));
    Tape.removeActive();
    expect(pitches()).toEqual(['C4']);
    expect(gameState.player.activeSlot).toBe(0);
    Tape.removeActive();
    expect(pitches()).toEqual([]);
    expect(gameState.player.activeSlot).toBe(0);
  });
});
