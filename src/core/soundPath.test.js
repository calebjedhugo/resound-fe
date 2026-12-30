/**
 * Walls dampen: what a sound's way through them costs it, and that gates,
 * creatures and the player's ear all go by it.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import { soundDistance, wallBetween } from 'core/soundPath';
import { WALL_DAMPING, WORLD_SCALE } from 'core/constants';

const at = (x, z, y = 0) => ({ x: x * WORLD_SCALE, y: y * WORLD_SCALE, z: z * WORLD_SCALE });
const wall = (x, z, y = 0) => ({ type: 'wall', position: { x, y, z } });
const area = (...walls) => ({
  entities: walls.map(({ position: { x, y, z } }) => ({ type: 'wall', position: at(x, z, y) })),
});

describe('The way through a wall', () => {
  it('counts its thickness over again, either way round', () => {
    const one = area(wall(2, 0));
    expect(soundDistance(one, at(0, 0), at(4, 0))).toBeCloseTo(12 + 3 * WALL_DAMPING);
    expect(soundDistance(one, at(4, 0), at(0, 0))).toBeCloseTo(12 + 3 * WALL_DAMPING);
    expect(wallBetween(area(wall(2, 0), wall(3, 0)), at(0, 0), at(5, 0))).toBeCloseTo(6);
    expect(soundDistance(one, at(0, 1), at(4, 1))).toBe(12);
  });

  it('grows smoothly as a corner comes between', () => {
    const corner = area(wall(2, 0));
    let last = 0;
    for (let z = 3; z >= 0; z -= 0.05) {
      const between = wallBetween(corner, at(0, z), at(4, 0.8));
      expect(Math.abs(between - last)).toBeLessThan(1);
      last = between;
    }
    expect(last).toBeGreaterThan(2);
  });

  it('passes over a wall lower than it', () => {
    expect(wallBetween(area(wall(2, 0)), at(0, 0, 1), at(4, 0, 1))).toBe(0);
    expect(wallBetween(area(wall(2, 0, 1)), at(0, 0, 1), at(4, 0, 1))).toBeCloseTo(3);
    // over its top half the way, then down into it
    const down = wallBetween(area(wall(2, 0)), at(0, 0, 1), at(4, 0));
    expect(down).toBeGreaterThan(1);
    expect(down).toBeLessThan(2);
  });
});

describe('In a room', () => {
  const singer = (x, z, pitch = 'C4') => ({
    type: 'creature',
    position: { x, y: 0, z },
    data: { song: [{ pitch, length: '1/1' }], drone: true, audibleRange: 12, maxSpeed: 0 },
  });
  const enter = (entities) => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'damp',
        name: 'damp',
        difficulty: 1,
        gridSize: 12,
        tempo: 120,
        playerStart: { x: 5, y: 0, z: 2 },
        entities: [
          {
            type: 'gate',
            position: { x: 5, y: 0, z: 1 },
            facing: 'south',
            mode: 'chord',
            song: [{ pitch: 'C4', length: '1/1' }],
          },
          ...entities,
        ],
      })
    );
  };
  const run = async () => {
    for (let i = 0; i < 150; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await ctx.tick(16);
    }
  };
  const volume = () => ctx.getCreatures()[0].instrument.volumeMultiplier;
  afterEach(() => PortalManager.reset());

  it('a gate no longer hears a voice a wall away it would hear in the open; the player hears it less', async () => {
    enter([singer(5, 4)]);
    await run();
    expect(ctx.getGates()[0].isOpen).toBe(true);
    const open = volume();

    enter([singer(5, 4), wall(5, 3)]);
    await run();
    expect(ctx.getGates()[0].isOpen).toBe(false);
    expect(volume()).toBeGreaterThan(0);
    expect(volume()).toBeLessThan(open * 0.6);
    expect(gameState.activeArea.id).toBe('damp');
  });

  it('a voice close behind a wall still reaches it', async () => {
    enter([singer(5, 3), wall(5, 2)]);
    await run();
    expect(ctx.getGates()[0].isOpen).toBe(true);
  });
});
