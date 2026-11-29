/**
 * Ramps that meet other ramps: a chain climbing storey after storey, ramps
 * side by side, a corner, and how a ramp is drawn against how it is walked.
 * Fixture ramps-consecutive (grid units, north = -z):
 *   chain   x 0: ramps at z -2 / -3 / -4 on storeys 0 / 1 / 2, all rising
 *           north, onto a storey-3 landing at z -5..-6
 *   pair    x 4 and 5, z -2: two storey-0 ramps side by side, rising north
 *   apart   x 8 (storey 0) and 9 (storey 2), z -2, side by side, north
 *   corner  x 12: z -2 storey 0 north, then z -3 storey 1 rising EAST onto a
 *           storey-2 tile at x 13
 */
import { Vector3 } from 'three/src/math/Vector3';
import { WORLD_SCALE, ELEVATION_HEIGHT, EYE_HEIGHT } from 'core/constants';
import Ramp from 'entities/Ramp';

const S = WORLD_SCALE;
const floorY = () => ctx.getPlayerPosition().y - EYE_HEIGHT;

// Walk with a world-axis key ('w' north, 's' south, 'a' west, 'd' east) in
// 50 ms steps, recording the floor height under the player at each
const walk = async (key, ms) => {
  const heights = [floorY()];
  ctx.holdKey(key);
  for (let t = 0; t < ms; t += 50) {
    await ctx.tick(50);
    heights.push(floorY());
  }
  ctx.releaseKey(key);
  return heights;
};

// The largest change in floor height between two steps (a 50 ms step at
// walking speed climbs at most 0.2 on a ramp; a drop or a pop is a storey)
const largestStep = (heights) =>
  heights.slice(1).reduce((max, h, i) => Math.max(max, Math.abs(h - heights[i])), 0);

describe('Consecutive ramps', () => {
  beforeEach(() => {
    ctx.loadPuzzle('ramps-consecutive');
  });

  it('a chain of three carries the player from storey 0 to storey 3, smoothly', async () => {
    ctx.setPlayerPosition({ x: 0, z: -1 * S });
    await ctx.tick(16);
    expect(ctx.getPlayerElevation()).toBe(0);

    const heights = await walk('w', 4000);

    expect(ctx.getPlayerElevation()).toBe(3);
    expect(floorY()).toBeCloseTo(3 * ELEVATION_HEIGHT);
    expect(ctx.getPlayerPosition().z).toBeLessThan(-4.5 * S); // on the landing
    expect(largestStep(heights)).toBeLessThan(0.3);
    // Never down on the way up
    heights.slice(1).forEach((h, i) => expect(h).toBeGreaterThanOrEqual(heights[i] - 1e-9));
  });

  it('and back down it to the ground', async () => {
    ctx.setPlayerPosition({ x: 0, z: -5.5 * S });
    await ctx.tick(16);
    expect(ctx.getPlayerElevation()).toBe(3);

    const heights = await walk('s', 4000);

    expect(ctx.getPlayerElevation()).toBe(0);
    expect(floorY()).toBeCloseTo(0);
    expect(largestStep(heights)).toBeLessThan(0.3);
  });

  it('side by side: across on one storey at the same height; two storeys apart, a wall', async () => {
    ctx.setPlayerPosition({ x: 4 * S, z: -2 * S });
    await ctx.tick(16);
    const before = floorY();
    expect(before).toBeCloseTo(ELEVATION_HEIGHT / 2);
    await walk('d', 600);
    expect(ctx.getPlayerPosition().x).toBeGreaterThan(4.5 * S); // on the other ramp
    expect(floorY()).toBeCloseTo(before);

    ctx.setPlayerPosition({ x: 8 * S, z: -2 * S });
    await ctx.tick(16);
    await walk('d', 800);
    expect(ctx.getPlayerPosition().x).toBeLessThan(8.5 * S);
    expect(floorY()).toBeCloseTo(ELEVATION_HEIGHT / 2);
  });

  it('a corner: up one ramp, then along the turned one onto storey 2', async () => {
    // Up the west side of the first (the turned ramp's low end is west)
    ctx.setPlayerPosition({ x: 12 * S - 1, z: -1 * S });
    await ctx.tick(16);
    await walk('w', 1300);
    expect(ctx.getPlayerPosition().z).toBeLessThan(-2.5 * S); // on the turned ramp
    expect(ctx.getPlayerElevation()).toBeGreaterThan(1);

    const heights = await walk('d', 1500);

    expect(ctx.getPlayerPosition().x).toBeGreaterThan(12.5 * S);
    expect(ctx.getPlayerElevation()).toBe(2);
    expect(largestStep(heights)).toBeLessThan(0.3);
  });

  it('a creature pushed up the chain climbs every ramp of it', () => {
    const creature = ctx.addCreature({ position: { x: 0, y: 0, z: -1.6 * S } });
    creature.push(0, -0.1); // floored on the first ramp's foot
    const heights = [creature.position.y];
    for (let i = 0; i < 120; i += 1) {
      creature.push(0, -0.1);
      heights.push(creature.position.y);
    }

    expect(creature.elevation).toBe(3);
    expect(creature.position.y).toBeCloseTo(3 * ELEVATION_HEIGHT);
    expect(largestStep(heights)).toBeLessThan(0.2);
  });
});

describe('A ramp is drawn rising the way it is walked', () => {
  // The shared wedge's high edge is at local -Z (entities/EntityLook); the
  // mesh's turn must carry it to where getYAtPosition is highest
  it('north, east, south and west alike', () => {
    for (const direction of ['north', 'east', 'south', 'west']) {
      const ramp = new Ramp({ x: 0, y: 0, z: 0 }, { direction });
      const high = new Vector3(0, 0, -1).applyAxisAngle(new Vector3(0, 1, 0), ramp.mesh.rotation.y);
      const edge = S / 2 - 0.01;
      expect([direction, ramp.getYAtPosition(high.x * edge, high.z * edge)]).toEqual([
        direction,
        expect.closeTo(ELEVATION_HEIGHT, 1),
      ]);
      expect(ramp.getYAtPosition(-high.x * edge, -high.z * edge)).toBeCloseTo(0, 1);
    }
  });
});
