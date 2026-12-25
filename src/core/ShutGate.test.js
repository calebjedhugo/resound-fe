/**
 * A gate that shuts ON the player (blind test 20): R from the gate's edge, the
 * body touching its box and the centre still outside, closes it at the press;
 * they must never walk on through it with the key, and always get back out.
 * The rule: CollisionDetector.shutGateBlocks.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import AbsorbManager from 'core/AbsorbManager';
import resolveSlide from 'core/SlideResolver';
import { PLAYER_COLLISION_RADIUS, WORLD_SCALE as W } from 'core/constants';

const DIR = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const w1 = (pitch) => ({ pitch, length: '1/1' });
const drone = (pitch, x, z) => ({
  type: 'creature',
  position: { x, y: 0, z },
  data: { song: [w1(pitch)], interval: 4, audibleRange: 14, maxSpeed: 0, drone: true },
});
const gateAt = (x, z, facing, more = {}) => ({
  type: 'gate',
  id: `g${x}${z}`,
  position: { x, y: 0, z },
  facing,
  song: [[w1('C3')]],
  mode: 'chord',
  ...more,
});
const wall = (x, z) => ({ type: 'wall', position: { x, y: 0, z } });

async function frame(ms = 17) {
  await jest.advanceTimersByTimeAsync(ms);
  gameState.musicalClock.update(ms / 1000);
  ctx.processMovement(ms / 1000);
  PortalManager.updateAreas(ms / 1000);
  PortalManager.update();
  AbsorbManager.update(ms / 1000);
}
async function runMs(ms) {
  // eslint-disable-next-line no-await-in-loop
  for (let t = 0; t < ms; t += 17) await frame();
}
function enter(entities) {
  PortalManager.enterWorld(
    PuzzleLoader.validate({
      id: 'edge-room',
      name: 'edge',
      difficulty: 1,
      gridSize: 14,
      tempo: 120,
      playerStart: { x: 1, y: 0, z: 12 },
      entities,
    })
  );
  return ctx.getGates();
}
const stand = (x, z) => Object.assign(gameState.player.position, { x: x * W, z: z * W });
const look = (dx, dz) => {
  gameState.camera.viewCenter = [Math.atan2(-dx, -dz), 0];
  gameState.camera.mouseOffset = [0, 0];
};
/** (the harness walks by the compass: w is north whatever the view) */
async function walk(dx, dz, ms) {
  const key = (dz < 0 && 'w') || (dz > 0 && 's') || (dx < 0 ? 'a' : 'd');
  ctx.holdKey(key);
  await runMs(ms);
  ctx.releaseKey(key);
}
const cell = () => [gameState.player.position.x / W, gameState.player.position.z / W];

afterEach(() => PortalManager.reset());

describe('R from the edge of a gate the key holds open', () => {
  for (const facing of Object.keys(DIR))
    for (const side of [1, -1]) {
      const [dx, dz] = DIR[facing].map((v) => v * side);
      it(`${facing} gate, ${
        side > 0 ? 'its facing' : 'its far'
      } side: shut, not walked through; the way back is free`, async () => {
        const [gate] = enter([
          gateAt(6, 6, facing),
          drone('C3', 6 + 2 * dx, 6 + 2 * dz),
          wall(6 + dz, 6 + dx),
          wall(6 - dz, 6 - dx),
        ]);
        await runMs(1500);
        expect(gate.isOpen).toBe(true);
        stand(6 + dx * 0.55, 6 + dz * 0.55);
        look(dx, dz);
        await frame();
        AbsorbManager.absorb();
        expect(AbsorbManager.busy).toBe(true); // accepted: the pole is refused by the centre's cell only
        expect(gate.isOpen).toBe(false);
        await walk(-dx, -dz, 2500);
        const [x, z] = cell();
        expect((x - 6) * dx + (z - 6) * dz).toBeGreaterThanOrEqual(0.5);
        await walk(dx, dz, 1500);
        const [bx, bz] = cell();
        expect((bx - 6) * dx + (bz - 6) * dz).toBeGreaterThan(1);
      });
    }

  it('a body behind that cannot give way: the pole takes it from the edge, and the player is out', async () => {
    const [gate] = enter([
      gateAt(6, 6, 'south'),
      drone('E3', 6, 7),
      wall(6, 8),
      wall(5, 6),
      wall(7, 6),
      wall(5, 7),
      wall(7, 7),
    ]);
    gate.open();
    stand(6, 6.55);
    gate._missing = ['x'];
    gate.close();
    look(0, 1);
    await frame();
    expect(gate.shutByTake).toBe(true);
    AbsorbManager.absorb();
    await runMs(1500);
    await walk(0, 1, 600);
    expect(cell()[1]).toBeGreaterThan(6.8);
    expect(gate.isOpen).toBe(false);
  });
});

/** Blind test 20: the far side still loading when the player steps into the open door */
describe('A door whose far area loads late', () => {
  const room = (id, other) =>
    PuzzleLoader.validate({
      id,
      name: id,
      difficulty: 1,
      gridSize: 14,
      tempo: 120,
      playerStart: { x: 6, y: 0, z: 10 },
      entities: [gateAt(6, 6, 'south', { id: 'door', link: { puzzleId: other, gateId: 'door' } })],
    });
  let arrive;
  beforeEach(() => {
    gameState.mode = 'PLAYING';
    const far = new Promise((resolve) => {
      arrive = () => resolve(room('late-b', 'late-a'));
    });
    jest.spyOn(PuzzleLoader, 'load').mockImplementation(() => far);
    PortalManager.enterWorld(room('late-a', 'late-b'));
    ctx.getGates()[0].open();
    stand(6, 6.2);
    PortalManager.update();
  });
  afterEach(() => {
    gameState.mode = 'MENU';
    jest.restoreAllMocks();
  });

  it('still open once it has loaded: the player crosses', async () => {
    await runMs(300);
    expect(gameState.currentPuzzle.id).toBe('late-a');
    arrive();
    await runMs(500);
    expect(gameState.currentPuzzle.id).toBe('late-b');
  });

  it('shut meanwhile (its key was taken): no crossing', async () => {
    const [gate] = ctx.getGates();
    gate._missing = ['x'];
    gate.close();
    arrive();
    await runMs(500);
    expect(gameState.currentPuzzle.id).toBe('late-a');
  });

  it('walked off meanwhile: no crossing', async () => {
    stand(6, 9);
    arrive();
    await runMs(500);
    expect(gameState.currentPuzzle.id).toBe('late-a');
  });

  it('the world left meanwhile: the late area is dropped', async () => {
    PortalManager.reset();
    arrive();
    await runMs(100);
    expect(PortalManager.getArea('late-b')).toBeFalsy();
  });
});

/** A gate that just shut, and a body moved by the game's own response (resolveSlide) */
describe('A shut gate and the body on it', () => {
  const step = (from, dx, dz, len = 0.134) => {
    const d = Math.hypot(dx, dz) || 1;
    return resolveSlide(
      from,
      { x: from.x + (dx / d) * len, z: from.z + (dz / d) * len },
      {
        radius: PLAYER_COLLISION_RADIUS,
        ignoreId: null,
        priorLevel: 0,
        grid: gameState.elevationGrid,
        y: 1.8,
      }
    );
  };
  const shut = (gate, byTake) => {
    gate.open();
    gate.close();
    gate._missing = byTake ? ['x'] : [];
  };
  const inside = (p, x, z) => Math.abs(p.x - x * W) < W / 2 && Math.abs(p.z - z * W) < W / 2;
  // a fixed sequence of turns (no Math.random: the same walks every run)
  const turns = (seed) => {
    let s = seed;
    return () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  };

  it.each([
    ['why: a key taken', true],
    ['why: anything else', false],
  ])(
    'two gates at a corner and a wall: from any place touching them, no walk gets in; there is always a way out (%s)',
    (_, byTake) => {
      const gates = enter([
        gateAt(6, 6, 'south'),
        gateAt(5, 7, 'east'),
        wall(7, 6),
        wall(5, 6),
        wall(5, 8),
      ]);
      gates.forEach((g) => shut(g, byTake));
      const next = turns(7);
      for (let i = 0; i < 300; i += 1) {
        // in the cell in front of both, touching one or both
        // (0.134 of a cell clear of the wall in the corner between them)
        const start = { x: (5.501 + 0.3 * next()) * W, z: (6.501 + 0.3 * next()) * W };
        if (Math.hypot(start.x / W - 5.5, start.z / W - 6.5) < 0.14) continue; // eslint-disable-line no-continue
        let p = start;
        let a = next() * 7;
        for (let k = 0; k < 120; k += 1) {
          if (k % 15 === 0) a = next() * 2 * Math.PI;
          p = step(p, Math.cos(a), Math.sin(a), k % 2 ? 0.35 : 0.067);
          expect(inside(p, 6, 6) || inside(p, 5, 7)).toBe(false);
        }
        p = start;
        for (let k = 0; k < 60; k += 1) p = step(p, 1, 1);
        expect(Math.min(p.x / W - 5.5, p.z / W - 6.5)).toBeGreaterThan(0.6);
      }
    }
  );

  it('centre inside a DOOR shut by a take: out by its facing side alone', () => {
    const [door] = enter([gateAt(6, 6, 'south', { link: { puzzleId: 'x', gateId: 'y' } })]);
    shut(door, true);
    const next = turns(11);
    for (let i = 0; i < 300; i += 1) {
      let p = { x: (5.51 + 0.98 * next()) * W, z: (5.51 + 0.98 * next()) * W };
      let a = 0;
      for (let k = 0; k < 200 && inside(p, 6, 6); k += 1) {
        if (k % 10 === 0) a = next() * 2 * Math.PI;
        p = step(p, Math.cos(a), Math.sin(a));
      }
      if (!inside(p, 6, 6)) expect(p.z).toBeGreaterThanOrEqual(6.5 * W);
      for (let k = 0; k < 60; k += 1) p = step(p, 0, 1);
      expect(p.z).toBeGreaterThan(7 * W);
    }
  });

  it('centre inside a PLAIN gate shut by a take: never past its middle, out by the side it is on', () => {
    const [gate] = enter([gateAt(6, 6, 'east'), wall(6, 5), wall(6, 7)]);
    shut(gate, true);
    for (const s of [1, -1]) {
      let p = { x: (6 + 0.2 * s) * W, z: 6 * W };
      for (let k = 0; k < 60; k += 1) p = step(p, -s, 0.2);
      expect(Math.sign(p.x - 6 * W)).toBe(s);
      for (let k = 0; k < 60; k += 1) p = step(p, s, 0);
      expect(Math.abs(p.x - 6 * W)).toBeGreaterThan(W);
    }
  });

  it('centre inside, shut for another reason (a one-way arrival): out by any side', () => {
    const [door] = enter([gateAt(6, 6, 'south', { link: { puzzleId: 'x', gateId: 'y' } })]);
    shut(door, false);
    for (const [dx, dz] of Object.values(DIR)) {
      let p = { x: 6 * W, z: 6 * W };
      for (let k = 0; k < 60; k += 1) p = step(p, dx, dz);
      expect(Math.max(Math.abs(p.x - 6 * W), Math.abs(p.z - 6 * W))).toBeGreaterThan(W);
    }
  });
});
