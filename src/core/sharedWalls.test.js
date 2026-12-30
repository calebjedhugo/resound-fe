import sharedWalls from 'core/sharedWalls';
import PuzzleLoader from 'core/PuzzleLoader';

const wall = (x, z, y = 0) => ({ type: 'wall', position: { x, y, z } });
const door = (id, x, z, facing, puzzleId, gateId, y = 0) => ({
  type: 'gate',
  id,
  position: { x, y, z },
  facing,
  song: [{ pitch: 'C4', length: '1/4' }],
  link: { puzzleId, gateId },
});
const level = (id, entities) => ({
  id,
  name: id,
  difficulty: 1,
  gridSize: 12,
  playerStart: { x: 1, y: 0, z: 1 },
  entities,
});

// `in` stands in a wall; `out` stands open, on a ledge a storey up
const inside = level('inside', [
  door('in', 5, 5, 'south', 'outside', 'out'),
  wall(4, 5),
  wall(6, 5),
  wall(5, 4),
]);
const outside = (...more) =>
  level('outside', [door('out', 2, 8, 'north', 'inside', 'in', 1), ...more]);
const between = (a, b) => sharedWalls(a, (id) => (id === b.id ? b : null));

describe('The wall a door stands in', () => {
  it('stands beside its other face too, not across the way in or out', () => {
    expect(between(outside(), inside).map((w) => w.position)).toEqual([
      { x: 1, y: 1, z: 8 },
      { x: 3, y: 1, z: 8 },
    ]);
    expect(between(inside, outside())).toEqual([]);
  });

  it('takes no cell where something stands already, but not for what is a storey below', () => {
    const gem = { type: 'creature', position: { x: 1, y: 1, z: 8 }, data: { song: [] } };
    expect(between(outside(gem, wall(3, 8)), inside).map((w) => w.position)).toEqual([
      { x: 3, y: 1, z: 8 },
    ]);
  });

  it('is not shared by faces whose walls run different ways, nor by a missing face', () => {
    const across = level('outside', [door('out', 2, 8, 'east', 'inside', 'in')]);
    expect(between(across, inside)).toEqual([]);
    expect(sharedWalls(outside(), () => null)).toEqual([]);
  });

  it('is loaded with the puzzle; a neighbour that cannot be loaded shares none', async () => {
    const files = { inside, outside: outside() };
    global.fetch = jest.fn((url) => {
      const data = files[url.slice('/puzzles/'.length, -'.json'.length)];
      return Promise.resolve({ ok: !!data, statusText: 'Not Found', json: async () => data });
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    PuzzleLoader.clearCache();
    const loaded = await PuzzleLoader.load('outside');
    expect(loaded.entities.filter((e) => e.shared)).toHaveLength(2);
    expect((await PuzzleLoader.load('inside')).entities).toHaveLength(4);

    delete files.inside;
    PuzzleLoader.clearCache();
    expect((await PuzzleLoader.load('outside')).entities).toHaveLength(1);
    PuzzleLoader.clearCache();
    delete global.fetch;
    jest.restoreAllMocks();
  });
});
