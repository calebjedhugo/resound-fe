/**
 * A gate opens at the completion of its song and stays open (ruled
 * 2026-12-24, replacing "open while the song loops"): whatever its singers
 * do next, until the pole takes one that opened it (GateKeys.test). Through the game's own paths: real
 * creatures singing on the beat (Creature.update / sing), the gate's
 * hearing and judging (ListeningManager, Gate, phraseMatching), the
 * player's position for the doorway, the pole's hold.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import { WORLD_SCALE } from 'core/constants';

const C4 = { pitch: 'C4', length: '1/4' };
const D4 = { pitch: 'D4', length: '1/4' };
const E4 = { pitch: 'E4', length: '1/4' };
const G4 = { pitch: 'G4', length: '1/4' };
const REST = { length: '1/4' };
const MS_PER_BEAT = 500; // 120 bpm

/**
 * A 10x10 room: the gate at cell (5, 3); singers a couple of cells south of
 * it (heard to 10); the player further south.
 */
function enterRoom({ song, singers }) {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'loop-room',
      name: 'Loop room',
      difficulty: 1,
      gridSize: 10,
      tempo: 120,
      playerStart: { x: 5, y: 0, z: 8 },
      entities: [
        { type: 'gate', position: { x: 5, y: 0, z: 3 }, song },
        ...singers.map(({ x = 5, z = 5, song: sung, interval, phase }) => ({
          type: 'creature',
          position: { x, y: 0, z },
          data: {
            song: sung,
            interval,
            audibleRange: 10,
            maxSpeed: 0,
            ...(phase === undefined ? {} : { phase }),
          },
        })),
      ],
    })
  );
  return { gate: ctx.getGates()[0], singers: ctx.getCreatures() };
}

// ~60 fps, as rAF delivers it
const FRAMES = [17, 17, 16, 17];
let frameIndex = 0;
async function frame(given = null) {
  const ms = given ?? FRAMES[frameIndex % FRAMES.length];
  frameIndex += 1;
  await jest.advanceTimersByTimeAsync(ms);
  const dt = ms / 1000;
  gameState.musicalClock.update(dt);
  PortalManager.updateAreas(dt);
  PortalManager.update();
  AbsorbManager.update(dt);
}

/** Frames for `beats`; `each` is called after every frame. */
async function runBeats(beats, each = () => {}) {
  const end = Date.now() + beats * MS_PER_BEAT;
  while (Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    await frame();
    each();
  }
}

async function untilOpen(gate, beats = 20) {
  const end = Date.now() + beats * MS_PER_BEAT;
  while (!gate.isOpen && Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    await frame();
  }
  expect(gate.isOpen).toBe(true);
}

/** Over `beats`, did the gate ever read closed? */
async function everClosed(gate, beats) {
  let closed = false;
  await runBeats(beats, () => {
    if (!gate.isOpen) closed = true;
  });
  return closed;
}

const moveTo = (creature, x, z) => {
  creature.position.x = x;
  creature.position.z = z;
};

beforeEach(() => {
  frameIndex = 0;
  gameState.mode = 'PLAYING';
});
afterEach(() => {
  gameState.mode = 'MENU';
});

describe('A gate opens on its completed song and stays open', () => {
  const MELODY = [C4, E4, G4];
  let gate;
  let singer;

  beforeEach(() => {
    // The door's exact melody, back to back (interval = its length)
    ({
      gate,
      singers: [singer],
    } = enterRoom({
      song: MELODY,
      singers: [{ song: MELODY, interval: 3 }],
    }));
  });

  it('opens at the completion of the first loop, not before', async () => {
    const opensAt = [];
    await runBeats(8, () => {
      if (gate.isOpen && opensAt.length === 0)
        opensAt.push(gameState.musicalClock.getCurrentBeat());
    });
    expect(opensAt).toHaveLength(1);
    // The singer starts on a downbeat; the first loop ends three beats on
    expect(opensAt[0]).toBeGreaterThanOrEqual(3);
    expect(opensAt[0]).toBeLessThan(4.5);
  });

  it('stays open, every frame, as the loop goes on — walked through or not', async () => {
    await untilOpen(gate);
    expect(await everClosed(gate, 12)).toBe(false);

    // In its cell, then out on the far side: nothing changes
    gameState.player.position = { ...gate.position, y: 1.8 };
    await frame();
    gameState.player.position = { x: gate.position.x, y: 1.8, z: gate.position.z - 6 };
    expect(await everClosed(gate, 12)).toBe(false);
    expect(gate.openings).toBe(1);
  });

  it('stays open when the loop stops: its singer moved out of range', async () => {
    await untilOpen(gate);
    await runBeats(4);
    moveTo(singer, gate.position.x, gate.position.z + 14); // heard to 10
    expect(await everClosed(gate, 12)).toBe(false);
    expect(gate.openings).toBe(1);
  });

  it('closes when the pole takes its singer, at the press', async () => {
    await untilOpen(gate);
    // Beside the singer, looking at it (north = -z)
    const { player, camera } = gameState;
    player.position.x = singer.position.x;
    player.position.z = singer.position.z + WORLD_SCALE;
    camera.viewCenter = [0, 0];
    camera.mouseOffset = [0, 0];
    await frame();
    AbsorbManager.absorb();
    expect(AbsorbManager.busy).toBe(true);
    expect(gate.isOpen).toBe(false);
    await runBeats(6); // the singer in the pole: nothing opens it again
    expect(player.inventory.filter(Boolean)).toHaveLength(1);
    expect(gate.isOpen).toBe(false);
  });

  it('the loop stopped, it stays open round the player standing in it, and once they are clear', async () => {
    await untilOpen(gate);
    gameState.player.position = { ...gate.position, y: 1.8 };
    gameState.player.elevation = 0;
    moveTo(singer, gate.position.x, gate.position.z + 14); // the loop stops
    expect(await everClosed(gate, 6)).toBe(false);

    gameState.player.position = { x: gate.position.x, y: 1.8, z: gate.position.z + 6 };
    expect(await everClosed(gate, 6)).toBe(false);
  });

  it("a stall (a long frame) across the next loop's downbeat janks but does not close it", async () => {
    await untilOpen(gate); // a frame after the first loop's end
    await runBeats(2.85); // just before the next loop's end — the one after is due there
    await frame(700); // the page freezes 0.7 s across that downbeat
    expect(await everClosed(gate, 8)).toBe(false);
  });
});

describe('Loops and their rests', () => {
  it("a song with a leading rest: the loop's rest is the loop's own, it holds", async () => {
    const song = [REST, C4];
    const { gate } = enterRoom({ song, singers: [{ song, interval: 2 }] });
    await untilOpen(gate);
    expect(await everClosed(gate, 12)).toBe(false);
  });

  it('a singer resting between songs: it opens on the first and stays open through every gap', async () => {
    const { gate } = enterRoom({ song: [C4], singers: [{ song: [C4], interval: 4 }] });
    await untilOpen(gate);
    expect(await everClosed(gate, 14)).toBe(false); // three more songs and their gaps
    expect(gate.openings).toBe(1);
  });
});

describe('Two singers looping a chord together', () => {
  it('opens on the two together and stays open when one is moved off', async () => {
    const { gate, singers } = enterRoom({
      song: [[C4, E4]],
      singers: [
        { x: 4, song: [C4], interval: 1 },
        { x: 6, song: [E4], interval: 1 },
      ],
    });
    await untilOpen(gate);
    expect(await everClosed(gate, 8)).toBe(false);

    moveTo(singers[1], gate.position.x + 14, gate.position.z);
    expect(await everClosed(gate, 8)).toBe(false);
  });
});

describe('An open gate judges nothing', () => {
  it('a stranger singing beside it brings no flash and no lockout, and leaves it open', async () => {
    const { gate, singers } = enterRoom({
      song: [C4],
      singers: [
        { song: [C4], interval: 1 },
        { x: 7, z: 1, song: [D4], interval: 64 }, // starts with the others
      ],
    });
    moveTo(singers[1], 999, 999); // out of earshot until wanted
    await untilOpen(gate);
    moveTo(singers[1], gate.position.x + 3, gate.position.z);
    let heard = false;
    let red = 0;
    singers[1].sing(); // a D4 now
    await runBeats(4, () => {
      heard = heard || singers[1].isSounding();
      red = Math.max(red, gate.lockoutGlow);
    });
    expect(heard).toBe(true);
    expect(red).toBe(0);
    expect(gate.isOpen).toBe(true);
  });
});

// Waking into a song (ruled 2026-11-29): a gate that wakes from a lockout
// while a song is already under way can only hear it from partway through —
// it waits quietly for the song's next start instead of calling the middle
// wrong (william-four-note's gate-2 was locked out forever by this: deaf for
// 3 beats, then a wrong note 1 beat in, every 4-beat loop).
describe('A gate waking from a lockout into a song', () => {
  const e = (pitch) => ({ pitch, length: '1/8' });
  const q = (pitch) => ({ pitch, length: '1/4' });
  const HALF_REST = { length: '1/2' };

  it('catches a loop it was locked out of while it was assembled, one singer a bar', async () => {
    const { gate, singers } = enterRoom({
      song: [e('C5'), e('C5'), e('B4'), e('A4'), q('B4'), q('C5')],
      singers: [
        { x: 3, song: [e('C5'), e('C5'), REST, HALF_REST], interval: 4, phase: 0 },
        { x: 4, song: [e('B4'), e('A4'), REST, HALF_REST], interval: 4, phase: 1 },
        { x: 6, song: [q('B4'), REST, HALF_REST], interval: 4, phase: 2 },
        { x: 7, song: [q('C5'), REST, HALF_REST], interval: 4, phase: 3 },
      ],
    });
    const homes = singers.map((s) => ({ x: s.position.x, z: s.position.z }));
    singers.forEach((s) => moveTo(s, 999, 999));
    const glows = [];
    const watch = () => glows.push(gate.lockoutGlow);
    // The singers come into earshot a bar apart: the partial song locks it out
    for (let i = 0; i < singers.length; i += 1) {
      moveTo(singers[i], homes[i].x, homes[i].z);
      // eslint-disable-next-line no-await-in-loop
      await runBeats(4, watch);
    }
    expect(Math.max(...glows)).toBeGreaterThan(0);
    await untilOpen(gate, 12);
    expect(await everClosed(gate, 8)).toBe(false);
  });

  it('a pause ends the waking: a wrong note after silence still locks it out', async () => {
    const { gate } = enterRoom({
      song: [C4, E4],
      singers: [{ song: [D4], interval: 8 }],
    });
    await runBeats(1);
    expect(gate.lockoutGlow).toBeGreaterThan(0); // the first D4
    await runBeats(5); // the lockout passes, the singer rests
    expect(gate.lockoutGlow).toBe(0);
    await runBeats(3); // the next D4, after a pause: a wrong note again
    expect(gate.lockoutGlow).toBeGreaterThan(0);
  });
});
