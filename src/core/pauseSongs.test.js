/**
 * Pausing: the songs stop with the clock and go on from the same place, so
 * what the gates hear of a take is the take, however often it was paused.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import ListeningManager from 'core/ListeningManager';
import PuzzleLoader from 'core/PuzzleLoader';

const SCALE = ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5'].map((pitch) => ({
  pitch,
  length: '1/4',
}));

async function runMs(ms) {
  for (let t = 0; t < ms; t += 10) {
    // eslint-disable-next-line no-await-in-loop
    await jest.advanceTimersByTimeAsync(10);
    gameState.musicalClock.update(0.01);
    PortalManager.updateAreas(0.01);
  }
}

describe('Pausing a song', () => {
  let heard;
  beforeEach(() => {
    heard = [];
    const level = {
      id: 'pause-room',
      name: 'pause-room',
      difficulty: 1,
      gridSize: 12,
      tempo: 120,
      playerStart: { x: 5, y: 0, z: 9 },
      entities: [
        { type: 'gate', id: 'g', position: { x: 5, y: 0, z: 2 }, facing: 'south', song: SCALE },
        {
          type: 'creature',
          position: { x: 5, y: 0, z: 5 },
          data: { song: SCALE, interval: 16, audibleRange: 15, maxSpeed: 0 },
        },
      ],
    };
    PortalManager.enterWorld(PuzzleLoader.validate(level));
    ListeningManager.registerListener({
      position: { x: 15, y: 0, z: 10 },
      onNoteCaptured: (note) => heard.push(note),
    });
  });
  afterEach(() => PortalManager.reset());

  it('sings nothing while paused, and goes on where it was: the gate opens on the take', async () => {
    const [gate] = ctx.getGates();
    await runMs(1250); // half way through the third note
    PortalManager.pauseWorld();
    await jest.advanceTimersByTimeAsync(20000);
    expect(heard.map((n) => n.pitch)).toEqual(['C4', 'D4', 'E4']);

    PortalManager.resumeWorld();
    await runMs(3000);
    expect(heard.map((n) => n.pitch)).toEqual(SCALE.map((n) => n.pitch));
    const [first] = heard;
    heard.forEach((n, i) => {
      expect(Math.abs(n.timestamp - first.timestamp - i * 500)).toBeLessThan(60);
    });
    expect(gate.isOpen).toBe(true);
  });
});
