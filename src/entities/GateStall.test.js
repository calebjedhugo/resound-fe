/**
 * A frame that takes longer than half a beat (a stalled machine, a tab come
 * back to) moves the world clock in one step. Nothing changed in what the
 * waiting gates hear, so none of them may call it a wrong note.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';

const MS_PER_BEAT = 500; // 120 bpm
const FRAMES = [17, 17, 16, 17];
let frameIndex = 0;

function step(ms) {
  const dt = ms / 1000;
  gameState.musicalClock.update(dt);
  PortalManager.updateAreas(dt);
  PortalManager.update();
  AbsorbManager.update(dt);
}
async function frame() {
  const ms = FRAMES[frameIndex % FRAMES.length];
  frameIndex += 1;
  await jest.advanceTimersByTimeAsync(ms);
  step(ms);
}
async function runBeats(beats) {
  const end = gameState.musicalClock.getCurrentBeat() + beats;
  // eslint-disable-next-line no-await-in-loop
  while (gameState.musicalClock.getCurrentBeat() < end) await frame();
}
/** One frame of `beats`: the wall clock goes on, every timer fires that much late. */
function stall(beats) {
  const ms = beats * MS_PER_BEAT;
  jest.setSystemTime(Date.now() + ms);
  step(ms);
}

function enterRoom(gate, creature) {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'stall-room',
      name: 'Stall room',
      difficulty: 1,
      gridSize: 12,
      tempo: 120,
      playerStart: { x: 10, y: 0, z: 10 },
      entities: [
        { type: 'gate', position: { x: 5, y: 0, z: 3 }, ...gate },
        {
          type: 'creature',
          position: { x: 5, y: 0, z: 5 },
          data: { audibleRange: 15, ...creature },
        },
      ],
    })
  );
  const [entity] = ctx.getGates();
  const flashes = jest.spyOn(entity, '_flashMismatch');
  return { gate: entity, flashes };
}

const D4_LOOP = { song: [{ pitch: 'D4', length: '1/4' }], interval: 1 };
const D4_DRONE = { song: [{ pitch: 'D4', length: '1/1' }], interval: 4, drone: true };
const KINDS = [
  ['chord', { mode: 'chord', song: [{ pitch: 'C4', length: '1/1' }] }, D4_DRONE],
  [
    'timed',
    {
      song: [
        { pitch: 'C4', length: '1/4' },
        { pitch: 'E4', length: '1/4' },
      ],
    },
    D4_LOOP,
  ],
];

describe('A long frame', () => {
  afterEach(() => PortalManager.reset());

  it.each(KINDS)(
    'a waiting %s gate flashes for no voice it already heard',
    async (_, gate, voice) => {
      const { flashes } = enterRoom(gate, voice);
      await runBeats(12);
      flashes.mockClear();
      for (const beats of [0.6, 1.5, 2.3, 8]) {
        stall(beats);
        // eslint-disable-next-line no-await-in-loop
        await runBeats(12);
        expect(flashes).not.toHaveBeenCalled();
      }
    }
  );

  it.each(KINDS)(
    'ordinary frames: a wrong voice new to a %s gate still flashes',
    async (_, gate, voice) => {
      const { flashes } = enterRoom(gate, { ...voice, audibleRange: 1 });
      await runBeats(12);
      expect(flashes).not.toHaveBeenCalled();
      ctx.getCreatures()[0].audibleRange = 15;
      await runBeats(12);
      expect(flashes).toHaveBeenCalled();
    }
  );

  it('a song sung through one still opens the gate', async () => {
    const { gate } = enterRoom(KINDS[1][1], { song: KINDS[1][1].song, interval: 4 });
    stall(1.5);
    await runBeats(16);
    expect(gate.isOpen).toBe(true);
  });
});
