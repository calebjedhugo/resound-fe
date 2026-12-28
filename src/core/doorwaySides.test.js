/**
 * A doorway is one place with two sides (ruled 2026-12-27). Stepping in still
 * puts the player in the area beyond at once, but the side they came in by
 * goes on showing the area they left, and a step back across it returns them
 * there, whatever stands behind the door on the far side. And a door seen
 * through a door is see-through before they step in, not from then on: what
 * it shows is scenery, which no creature, gate or saved game can tell is
 * there.
 */
import gameState from 'core/GameState';
import ListeningManager from 'core/ListeningManager';
import PortalManager from 'core/PortalManager';
import SaveGame from 'core/SaveGame';
import WorldMemory from 'core/WorldMemory';
import { WORLD_SCALE } from 'core/constants';
import { TEST_PUZZLES } from '../__tests__/helpers/testUtils';

const C4 = [{ pitch: 'C4', length: '1/4' }];
const at = (x, z) => ({ x, y: 0, z });
const door = (id, x, z, facing, puzzleId, gateId, more = {}) => ({
  type: 'gate',
  id,
  facing,
  position: at(x, z),
  song: C4,
  link: { puzzleId, gateId },
  ...more,
});
const level = (id, entities) => ({
  id,
  name: id,
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 5, y: 0, z: 9 },
  entities,
});
// near --(d)-- far --(e)-- third: `far`'s face of d has a wall right behind it
const LEVELS = {
  near: level('near', [door('d', 5, 5, 'south', 'far', 'd')]),
  far: level('far', [
    door('d', 5, 5, 'north', 'near', 'd'),
    { type: 'wall', position: at(5, 6) },
    door('e', 5, 2, 'south', 'third', 'e', { alwaysOpen: true }),
  ]),
  third: level('third', [
    door('e', 5, 5, 'north', 'far', 'e', { alwaysOpen: true }),
    {
      type: 'creature',
      position: at(5, 4),
      // (not the doors' song: heard through e it would open d)
      data: { song: [{ pitch: 'D5', length: '1/4' }], interval: 2, audibleRange: 60 },
    },
  ]),
};

const renderer = () => ({
  clippingPlanes: [],
  passes: [],
  setRenderTarget(target) {
    this.target = target;
  },
  render(scene) {
    this.passes.push({ target: this.target, scene });
  },
  getDrawingBufferSize: (size) => size.set(800, 600),
});
const eye = () => ({ position: { ...gameState.player.position } });
const gateOf = (area, id) => area.entityManager.getByType('gate').find((g) => g.gateId === id);
const shownPanels = (gate) => gate.mesh.children.filter((c) => c._isPortalSurface && c.visible);

/** Load `near`, its door d open, the player `z` units south of its centre. */
async function standBefore(z = 2.5) {
  ctx.loadPuzzle('near');
  await jest.runAllTimersAsync();
  gateOf(gameState.activeArea, 'd').open();
  gateOf(PortalManager.getArea('far'), 'd').open();
  ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 5 * WORLD_SCALE + z });
}

/** Let the areas seen two doors away be built. */
async function sceneryLoads() {
  await ctx.tick(400);
  await jest.runAllTimersAsync();
}

async function walk(key, ms) {
  ctx.holdKey(key);
  await ctx.tick(ms);
  ctx.releaseKey(key);
}

const areaId = () => gameState.currentPuzzle.id;
const offsetZ = () => gameState.player.position.z - 5 * WORLD_SCALE;

beforeEach(() => {
  Object.assign(TEST_PUZZLES, JSON.parse(JSON.stringify(LEVELS)));
  global.fetch = jest.fn((url) => {
    const [, id] = url.match(/\/puzzles\/(.+)\.json$/);
    return LEVELS[id]
      ? Promise.resolve({
          ok: true,
          json: () => Promise.resolve(JSON.parse(JSON.stringify(LEVELS[id]))),
        })
      : Promise.resolve({ ok: false, statusText: 'Not Found' });
  });
});
afterEach(() => {
  PortalManager.reset();
  delete global.fetch;
});

describe('The side of a doorway the player came in by', () => {
  it('shows the area they left, and only that side does', async () => {
    await standBefore();
    await walk('w', 400); // 1.6 units: just inside, crossed
    expect(areaId()).toBe('far');

    const draws = renderer();
    PortalManager.renderPortals(draws, eye());

    const shown = shownPanels(gateOf(gameState.activeArea, 'd'));
    expect(shown).toHaveLength(1);
    expect(shown[0].position.z).toBeGreaterThan(0); // the south side
    expect(draws.passes.map((p) => p.scene)).toContain(PortalManager.getArea('near').scene);
  });

  it('is crossed at walking pace: no frame moves them further than a step', async () => {
    await standBefore();
    ctx.holdKey('w');
    let was = offsetZ();
    let longest = 0;
    while (areaId() === 'near' || offsetZ() > 0) {
      await ctx.tick(16); // eslint-disable-line no-await-in-loop
      longest = Math.max(longest, was - offsetZ()); // (both doors stand at z 5)
      was = offsetZ();
    }
    ctx.releaseKey('w');
    expect(longest).toBeLessThan(0.064 + 0.02);
  });

  it('takes them back when they step out by it, wall or no wall', async () => {
    await standBefore();
    await walk('w', 400);
    await walk('s', 800); // 3.2 units: the far face has a wall at its back

    expect(areaId()).toBe('near');
    expect(offsetZ()).toBeGreaterThan(2);
  });

  it('steady at the edge: one crossing each way, none while they stand', async () => {
    await standBefore();
    const crossings = jest.fn();
    const before = PortalManager._onCrossed;
    PortalManager._onCrossed = crossings;
    await walk('w', 400);
    await ctx.tick(500);
    expect(crossings).toHaveBeenCalledTimes(1);

    await walk('s', 160); // back over the edge, just
    await ctx.tick(500);
    expect(areaId()).toBe('near');
    expect(crossings).toHaveBeenCalledTimes(2);

    await walk('w', 200); // and on in again
    expect(areaId()).toBe('far');
    expect(crossings).toHaveBeenCalledTimes(3);
    PortalManager._onCrossed = before;
  });

  it('back on the near side, the door shows the far area, but not at their back', async () => {
    await standBefore();
    await walk('w', 400);
    await walk('s', 160);
    expect(areaId()).toBe('near');

    PortalManager.renderPortals(renderer(), eye());

    const shown = shownPanels(gateOf(gameState.activeArea, 'd'));
    expect(shown).toHaveLength(3);
    expect(shown.some((c) => c.position.z > 0)).toBe(false);
  });

  it('a door that shut round them shows no way back, and gives none', async () => {
    await standBefore();
    await walk('w', 400);
    gateOf(gameState.activeArea, 'd').close();
    gateOf(PortalManager.getArea('near'), 'd').close();

    PortalManager.renderPortals(renderer(), eye());
    expect(shownPanels(gateOf(gameState.activeArea, 'd'))).toHaveLength(0);
    await walk('s', 800);
    expect(areaId()).toBe('far'); // the wall holds
    await walk('w', 1200); // and its own room is the way out
    expect(offsetZ()).toBeLessThan(-1.9);
  });

  it('a creature held through it all comes back with them', async () => {
    await standBefore();
    const held = { id: 'held', spec: { song: C4 } };
    gameState.player.inventory = [held];
    await walk('w', 400);
    await walk('s', 800);
    expect(gameState.player.inventory).toEqual([held]);
  });

  it('is remembered by a save made in the doorway', async () => {
    await standBefore();
    SaveGame.begin(LEVELS.near);
    await walk('w', 400);
    const saved = SaveGame.capture();
    SaveGame.end();
    expect(saved.player).toMatchObject({ insideDoor: 'd', doorSide: 'south', doorCrossed: true });

    PortalManager.reset();
    PortalManager.enterWorld(
      JSON.parse(JSON.stringify(LEVELS.far)),
      saved,
      new Map(Object.entries(JSON.parse(JSON.stringify(LEVELS))))
    );
    await jest.runAllTimersAsync();
    await walk('s', 800);
    expect(areaId()).toBe('near');
  });
});

describe('The two drawings of a doorway’s cell', () => {
  it('take the same light: the creatures’ of both sides, each fading toward the other', async () => {
    await standBefore();
    await ctx.tick(32);
    const near = gameState.activeArea;
    const far = PortalManager.getArea('far');
    const doorOf = (area) => {
      const u = area.light.uniforms;
      return {
        at: [...u.uDoorAt.value.slice(0, 4)],
        to: [...u.uDoorTo.value.slice(0, 4)],
        out: [...u.uDoorOut.value.slice(0, 4)],
      };
    };
    const a = doorOf(near);
    const b = doorOf(far);
    expect(near.light.uniforms.uDoorCount.value).toBe(1);
    expect(a.at[3]).toBe(1); // open: light comes through
    // Each is where the other leads, and one's near side is the other's far
    expect(a.to.slice(0, 2)).toEqual([b.at[0], b.at[2]]);
    expect(b.to.slice(0, 2)).toEqual([a.at[0], a.at[2]]);
    expect(a.out[1]).toBeCloseTo(-b.out[1]);

    // A lit creature beyond, a cell from the door, falls in this area's cell
    // as far from the door as it stands from its own
    far.light.uniforms.uLightPos.value.set([5 * WORLD_SCALE, 1, 5 * WORLD_SCALE - 3, 4.5]);
    far.light.uniforms.uLightCol.value.set([1, 0.5, 0.25]);
    far.light.uniforms.uLightCount.value = 1;
    PortalManager._joinDoorCells();
    const { uFarPos, uFarCol, uFarCount } = near.light.uniforms;
    expect(uFarCount.value).toBe(1);
    expect([...uFarPos.value.slice(0, 4)]).toEqual([5 * WORLD_SCALE, 1, 5 * WORLD_SCALE - 3, 4.5]);
    expect([...uFarCol.value.slice(0, 4)]).toEqual([1, 0.5, 0.25, 1]);

    // Shut, none does
    gateOf(near, 'd').close();
    gateOf(far, 'd').close();
    PortalManager._joinDoorCells();
    expect(uFarCount.value).toBe(0);
  });
});

describe('A door that turns the player', () => {
  it('turns them back when they step back out of it', async () => {
    // In heading west by l, out of u heading east
    const turning = level('turning', [
      door('l', 1, 8, 'east', 'turning', 'u', { turns: true, alwaysOpen: true }),
      door('u', 1, 3, 'east', 'turning', 'l', { turns: true, alwaysOpen: true }),
    ]);
    TEST_PUZZLES.turning = turning;
    ctx.loadPuzzle('turning');
    gameState.camera.viewCenter = [Math.PI / 2, 0];
    ctx.setPlayerPosition({ x: 1 * WORLD_SCALE + 2.5, z: 8 * WORLD_SCALE + 0.4 });
    ctx.holdKey('a'); // west, into l
    // (the harness walks by the compass, not the heading: stop at the turn)
    // eslint-disable-next-line no-await-in-loop
    while (!PortalManager.doorwayState()) await ctx.tick(16);
    ctx.releaseKey('a');
    const { position } = gameState.player;
    expect(position.z).toBeCloseTo(3 * WORLD_SCALE - 0.4);
    expect(position.x).toBeLessThan(1 * WORLD_SCALE); // u's west side: they came in by it
    expect(PortalManager.doorwayState()).toEqual({ side: 'west', crossed: true });

    ctx.holdKey('a'); // back the way they came: west, from here
    // eslint-disable-next-line no-await-in-loop
    while (PortalManager.doorwayState().crossed) await ctx.tick(16);
    ctx.releaseKey('a');
    expect(gameState.player.position.z).toBeCloseTo(8 * WORLD_SCALE + 0.4);
    expect(gameState.player.position.x).toBeGreaterThan(1 * WORLD_SCALE);
    expect(Math.sin(gameState.camera.viewCenter[0])).toBeCloseTo(1); // west again
  });
});

describe('A door seen through a door', () => {
  it('is see-through before the player steps in, and the same after', async () => {
    await standBefore();
    await sceneryLoads();
    const beyond = PortalManager._scenery.get('third');
    expect(beyond).toBeTruthy();

    const draws = renderer();
    const panels = [];
    const farScene = PortalManager.getArea('far').scene;
    const drawPass = draws.render.bind(draws);
    draws.render = (scene) => {
      if (scene === farScene) panels.push(shownPanels(gateOf(PortalManager.getArea('far'), 'e')));
      drawPass(scene);
    };
    PortalManager.renderPortals(draws, eye());
    // Drawn into the far door first, then shown in the picture of the near one
    expect(draws.passes.some((p) => p.scene === beyond.scene)).toBe(true);
    expect(Math.max(...panels.map((p) => p.length))).toBeGreaterThan(0);
    // ...and only for it: no other eye may see a picture made for this one
    expect(shownPanels(gateOf(PortalManager.getArea('far'), 'e'))).toHaveLength(0);

    ctx.holdKey('w');
    while (areaId() === 'near') await ctx.tick(16); // eslint-disable-line no-await-in-loop
    ctx.releaseKey('w');
    PortalManager.renderPortals(draws, eye());
    expect(shownPanels(gateOf(gameState.activeArea, 'e')).length).toBeGreaterThan(0);
  });

  it('shows scenery: silent, unheard, still, not among the live areas nor a save', async () => {
    await standBefore();
    const emitted = jest.spyOn(ListeningManager, 'emitNote');
    await sceneryLoads();
    const scenery = PortalManager._scenery.get('third');
    const [creature] = scenery.entityManager.getByType('creature');
    const spot = { ...creature.position };
    await ctx.tick(4000); // its song comes round every second

    expect(emitted).not.toHaveBeenCalled();
    expect(creature.position).toEqual(spot);
    for (const entity of scenery.entities) expect(ListeningManager.listeners).not.toContain(entity);
    expect(PortalManager.getArea('third')).toBeNull();
    expect(PortalManager.loadedAreas().map((a) => a.id)).toEqual(['near', 'far']);
    expect(JSON.stringify(WorldMemory.save(PortalManager.loadedAreas()))).not.toContain('"third"');
    emitted.mockRestore();
  });

  it('becomes the live area once the player is next to it; the live one left becomes scenery', async () => {
    await standBefore();
    await sceneryLoads();
    await walk('w', 1200); // through, and out of the doorway into far
    await jest.runAllTimersAsync();
    const third = PortalManager.getArea('third');
    expect(third).toBeTruthy();
    expect(third.scenery).toBe(false);
    expect(PortalManager._scenery.has('third')).toBe(false);
    const [creature] = third.entityManager.getByType('creature');
    creature.position.x += 0.5; // (as if it had drifted)

    await walk('s', 1600); // back into the door from this side, and through
    expect(areaId()).toBe('near');
    const scenery = PortalManager._scenery.get('third');
    expect(scenery).toBe(third); // the same one, its doors' pictures kept
    expect(scenery.scenery).toBe(true);
    // Live again, it is as it was left
    await walk('w', 1600);
    await jest.runAllTimersAsync();
    const [again] = PortalManager.getArea('third').entityManager.getByType('creature');
    expect(again.position.x).toBeCloseTo(creature.position.x);
  });

  it('goes on showing while the live area that replaces it is built: no gap at the crossing', async () => {
    await standBefore();
    await sceneryLoads();
    ctx.holdKey('w');
    while (areaId() === 'near') await ctx.tick(16); // eslint-disable-line no-await-in-loop
    ctx.releaseKey('w');

    // The frame of the crossing: third is a neighbour now, and not built yet
    PortalManager.renderPortals(renderer(), eye());
    const seen = PortalManager.getArea('third') || PortalManager._scenery.get('third');
    expect(seen).toBeTruthy();
    expect(shownPanels(gateOf(gameState.activeArea, 'e')).length).toBeGreaterThan(0);

    await jest.runAllTimersAsync();
    expect(PortalManager.getArea('third').scenery).toBe(false);
    expect(PortalManager._scenery.has('third')).toBe(false);
  });

  it('is not built while the door before it is shut', async () => {
    ctx.loadPuzzle('near');
    await jest.runAllTimersAsync();
    await sceneryLoads();
    expect(PortalManager._scenery.size).toBe(0);
  });
});
