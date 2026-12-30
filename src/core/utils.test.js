import { HEARING_MARGIN } from 'core/constants';
import { getDistanceVolume } from 'core/utils';

describe('How loud a voice is to the player', () => {
  const at = (distance, range) => getDistanceVolume(distance, range);

  it('fades in from nothing well past its range, with no step', () => {
    const edge = 15 + HEARING_MARGIN;
    expect(at(edge, 15)).toBe(0);
    expect(at(edge + 5, 15)).toBe(0);
    expect(at(edge - 0.1, 15)).toBeGreaterThan(0);
    expect(at(edge - 0.1, 15)).toBeLessThan(0.002);
  });

  it('is clear at its range, and a few steps past it: where a gate may still hear it', () => {
    for (const range of [8, 12, 16, 25]) {
      expect(at(range, range)).toBeGreaterThan(0.045);
      expect(at(range + 4, range)).toBeGreaterThan(0.025);
    }
  });

  it('grows all the way in, the most by far close beside it', () => {
    const steps = [15, 12, 9, 6, 4, 3, 2].map((d) => at(d, 15));
    const gains = steps.slice(1).map((v, i) => v - steps[i]);
    expect(gains.every((g) => g > 0)).toBe(true);
    expect(at(7.5, 15)).toBeLessThan(at(2, 15) / 4);
  });

  it('a voice of less range is quieter at every distance', () => {
    for (const d of [2, 4, 7]) expect(at(d, 8)).toBeLessThan(at(d, 16) / 2);
  });

  it('falls as 1/distance: half as far, twice the sound (over the least heard)', () => {
    const floor = at(5, 20) - 2 * at(10, 20);
    expect(at(2.5, 20) - 2 * at(5, 20)).toBeCloseTo(floor);
  });

  it('grows no louder once right beside it', () => {
    expect(at(0, 15)).toBe(at(2, 15));
  });
});
