/**
 * E24 (round 25): the pulse through a door is CONTINUOUS. The blend is half
 * way at the door cell's centre plane, mirrored through it, so the point a
 * crossing leaves and the point it arrives at read the same pulse; every door
 * adds its pull (no "strongest door" switch); and a world starts at the pulse
 * of its spawn (a deep link does not glide in). BLEND=r24 is round 24's rule.
 */
import gameState from 'core/GameState';
import PortalManager, { doorBlend, tempoAt } from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import { WORLD_SCALE } from 'core/constants';
import { portalMapping } from 'core/portalMath';
import portalLiveB from '../__tests__/fixtures/puzzles/portal-live-b.json';

const R24 = process.env.BLEND === 'r24';

function installFetchMock(puzzles) {
  global.fetch = jest.fn((url) => {
    const match = url.match(/^\/puzzles\/([a-zA-Z0-9_-]+)\.json$/);
    const data = match && puzzles[match[1]];
    if (data)
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      });
    return Promise.resolve({ ok: false, statusText: 'Not Found' });
  });
}

describe('E24 round 25: a continuous pulse through doors', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('doorBlend: the trigger point and its mapped arrival point sum to one (translated and turned pairs)', () => {
    const W = WORLD_SCALE;
    const pairs = [
      [
        { position: { x: 7 * W, y: 0, z: 0 }, facing: 'west' },
        { position: { x: -3 * W, y: 0, z: -2 * W }, facing: 'east' },
      ],
      [
        { position: { x: 0, y: 0, z: 4 * W }, facing: 'north' },
        { position: { x: 3 * W, y: 0, z: 0 }, facing: 'east' },
      ], // a quarter turn
    ];
    for (const [a, b] of pairs) {
      const m = portalMapping(a.position, a.facing, b.position, b.facing);
      for (const [ox, oz] of [
        [0, 0],
        [1.1, 0.3],
        [-1.1, 1.2],
        [0.4, -1.2],
        [1.2, 1.2],
      ]) {
        const p = { x: a.position.x + ox, y: 0, z: a.position.z + oz };
        const q = m.map(p);
        expect(doorBlend(a, p, 15) + doorBlend(b, q, 15)).toBeCloseTo(1, 9);
      }
    }
    // far on its room side: nothing; at the centre: half
    const g = pairs[0][0];
    expect(doorBlend(g, { x: g.position.x - 16, z: 0 }, 15)).toBe(0);
    expect(doorBlend(g, { x: g.position.x, z: 0 }, 15)).toBeCloseTo(0.5, 9);
  });

  it('walking through a door the pulse never steps more than 0.5% in a frame (120 -> 60)', async () => {
    installFetchMock({ 'portal-live-b': portalLiveB });
    ctx.loadPuzzle('portal-live-a'); // door-a (5,2) facing north -> door-b in B (60 bpm)
    await jest.runAllTimersAsync();
    const [doorA] = ctx.getGates();
    doorA.open();
    const clock = gameState.musicalClock;
    let worst = 0;
    let last = null;
    let crossed = false;
    // from 5 cells north of the door, south through it into B, then 4 cells on
    gameState.player.position = { x: 5 * WORLD_SCALE, y: 1.8, z: -3 * WORLD_SCALE + 0.01 };
    for (let i = 0; i < 1200; i += 1) {
      const dt = 1 / 60;
      // eslint-disable-next-line no-await-in-loop
      await jest.advanceTimersByTimeAsync(16);
      clock.update(dt);
      PortalManager.updateAreas(dt);
      PortalManager.update();
      // eslint-disable-next-line no-await-in-loop
      await jest.runAllTimersAsync();
      if (last !== null) worst = Math.max(worst, Math.abs(clock.tempo / last - 1));
      last = clock.tempo;
      if (gameState.currentPuzzle.id === 'portal-live-b') crossed = true;
      const p = gameState.player.position;
      // 4 units a second along the door's axis (A: +z; once in B: B's door faces south, go +z too)
      gameState.player.position = { x: p.x, y: p.y, z: p.z + 4 * dt };
      if (
        crossed &&
        gameState.player.position.z >
          PortalManager.getArea('portal-live-b').entities.find((e) => e.gateId === 'door-b')
            .position.z +
            12
      )
        break;
    }
    expect(crossed).toBe(true);
    expect(worst).toBeLessThan(0.005);
  });

  it('a world starts at the pulse of its spawn: no glide in, no pulse wake', () => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'deep-link',
        name: 'Deep link',
        difficulty: 1,
        gridSize: 12,
        tempo: 120,
        tempoPath: [
          { at: [0, 5], tempo: 60 },
          { at: [10, 5], tempo: 60 },
        ],
        playerStart: { x: 5, y: 0, z: 5 },
        entities: [
          { type: 'gate', position: { x: 2, y: 0, z: 2 }, song: [{ pitch: 'C4', length: '1/4' }] },
        ],
      })
    );
    const clock = gameState.musicalClock;
    const wakes0 = PortalManager.pulseWakes || 0;
    expect(tempoAt(gameState.activeArea, gameState.player.position)).toBeCloseTo(60, 6);
    clock.update(1 / 60);
    PortalManager.updateAreas(1 / 60);
    if (R24) {
      expect(clock.tempo).toBeGreaterThan(100); // round 24: it glides down from the level's 120
    } else {
      expect(clock.tempo).toBeCloseTo(60, 6);
      expect((PortalManager.pulseWakes || 0) - wakes0).toBe(0);
    }
  });

  it('E19 round 27: the first pulse is set BEFORE the areas update (no first song laid out at the level tempo)', () => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'deep-link-order',
        name: 'Deep link order',
        difficulty: 1,
        gridSize: 12,
        tempo: 120,
        tempoPath: [
          { at: [0, 5], tempo: 60 },
          { at: [10, 5], tempo: 60 },
        ],
        playerStart: { x: 5, y: 0, z: 5 },
        entities: [
          { type: 'gate', position: { x: 2, y: 0, z: 2 }, song: [{ pitch: 'C4', length: '1/4' }] },
        ],
      })
    );
    const clock = gameState.musicalClock;
    const area = gameState.activeArea;
    const seen = [];
    const realUpdate = area.update.bind(area);
    area.update = (dt) => {
      seen.push(clock.tempo);
      realUpdate(dt);
    };
    clock.update(1 / 60);
    PortalManager.updateAreas(1 / 60);
    PortalManager.updateAreas(1 / 60);
    if (R24) {
      expect(seen[0]).toBeCloseTo(120, 6); // round 24's rule glides; no first-frame set
    } else {
      expect(seen[0]).toBeCloseTo(60, 6);
      expect(seen[1]).toBeCloseTo(60, 6);
    }
  });
});
