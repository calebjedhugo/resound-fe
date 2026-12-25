/**
 * World time (core/WorldClock): the wall clock until the pulse first moves,
 * then beats at the entry tempo, continuous where it takes over.
 */
import gameState from 'core/GameState';
import WorldClock from 'core/WorldClock';
import { worldNow, worldTempo } from 'core/worldTime';

const FRAME_MS = 20;

describe('World time', () => {
  let clock;
  beforeEach(() => {
    gameState.initMusicalClock(120);
    clock = gameState.musicalClock;
  });
  afterEach(() => {
    gameState.musicalClock = null;
  });
  const frames = (n) => {
    for (let i = 0; i < n; i += 1) {
      jest.advanceTimersByTime(FRAME_MS);
      clock.update(FRAME_MS / 1000);
    }
  };

  it('is the wall clock while the pulse has never moved', () => {
    expect(clock).toBeInstanceOf(WorldClock);
    frames(100);
    clock.setTempo(120); // no move
    frames(10);
    jest.advanceTimersByTime(7);
    expect(worldNow()).toBe(Date.now());
    expect(worldTempo()).toBe(120);
  });

  it('takes over without a jump, and counts beats at the entry tempo whatever the pulse', () => {
    frames(50);
    const wall = Date.now();
    clock.setTempo(60);
    expect(worldNow()).toBeCloseTo(wall, 6);
    const beat = clock.getCurrentBeat();
    frames(100); // 2 s at 60: two beats
    expect(clock.getCurrentBeat() - beat).toBeCloseTo(2, 9);
    expect(worldNow() - wall).toBeCloseTo(1000, 6); // two beats at 120
    expect(worldTempo()).toBe(120);
    clock.setTempo(120); // back at the entry tempo it stays beat time
    frames(50);
    expect(worldNow() - wall).toBeCloseTo(2000, 6);
  });

  it('runs on between two updates, never more than 50 ms ahead (a stalled frame)', () => {
    clock.setTempo(60);
    frames(1);
    const at = worldNow();
    jest.advanceTimersByTime(20);
    expect(worldNow() - at).toBeCloseTo(10, 6);
    jest.advanceTimersByTime(500);
    expect(worldNow() - at).toBeCloseTo(25, 6);
  });

  it('with no clock it is the wall clock at 120', () => {
    gameState.musicalClock = null;
    expect(worldNow()).toBe(Date.now());
    expect(worldTempo()).toBe(120);
  });
});
