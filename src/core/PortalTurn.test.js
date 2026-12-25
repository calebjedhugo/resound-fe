/**
 * E26 (round 22): doors that turn. A linked pair whose faces both carry `turns: true` maps by the
 * turn between their authored facings: the view through a face looks out of the turned partner face,
 * and walking through turns the player's heading and offset the same way. Without the flag (every
 * older level, whose faces often share the editor's default facing) a door maps by translation.
 */
import gameState from 'core/GameState';
import PortalManager, { doorTurn } from 'core/PortalManager';
import { WORLD_SCALE } from 'core/constants';
import { TEST_PUZZLES } from '../__tests__/helpers/testUtils';

const C4 = [{ pitch: 'C4', length: '1/4' }];
// Two doors on the same west wall, both facing east (the turns' L and U): in through one heading
// west, out of the other heading EAST (a half turn)
const level = (turns) => ({
  id: `turn-room-${turns ? 'on' : 'off'}`,
  name: 'Turn room',
  difficulty: 1,
  gridSize: 12,
  tempo: 120,
  playerStart: { x: 6, y: 0, z: 6 },
  entities: [
    {
      type: 'gate',
      id: 'l',
      facing: 'east',
      turns,
      alwaysOpen: true,
      link: { puzzleId: `turn-room-${turns ? 'on' : 'off'}`, gateId: 'u' },
      position: { x: 1, y: 0, z: 8 },
      song: C4,
    },
    {
      type: 'gate',
      id: 'u',
      facing: 'east',
      turns,
      alwaysOpen: true,
      link: { puzzleId: `turn-room-${turns ? 'on' : 'off'}`, gateId: 'l' },
      position: { x: 1, y: 0, z: 3 },
      song: C4,
    },
  ],
});

async function stepTo(x, z) {
  gameState.player.position = { x, y: 1.8, z };
  gameState.player.elevation = 0;
  PortalManager.update();
  await jest.runAllTimersAsync();
}

describe('Doors that turn (E26)', () => {
  beforeEach(() => {
    TEST_PUZZLES['turn-room-on'] = level(true);
    TEST_PUZZLES['turn-room-off'] = level(false);
    gameState.mode = 'PLAYING';
  });
  afterEach(() => {
    PortalManager.reset();
    gameState.mode = 'MENU';
  });

  it('doorTurn: 0 without the flag on both faces, else the quarter turns between the facings', () => {
    const g = (facing, turns) => ({ facing, turns });
    expect(doorTurn(g('north', false), g('north', false))).toBe(0);
    expect(doorTurn(g('north', true), g('south', true))).toBe(0); // opposite: a translation
    expect(doorTurn(g('east', true), g('east', true))).toBe(2);
    expect(doorTurn(g('east', true), g('north', true))).toBe(1); // west in, north out: a quarter turn clockwise
    expect(doorTurn(g('east', true), g('north', false))).toBe(0);
  });

  it('flagged: walking west into L comes out of U heading east, mirrored across the cell', async () => {
    ctx.loadPuzzle('turn-room-on');
    await jest.runAllTimersAsync();
    gameState.camera.viewCenter = [Math.PI / 2, 0]; // heading west
    await stepTo(1 * WORLD_SCALE + 1, 8 * WORLD_SCALE + 0.5); // into L's cell from its east side
    const [yaw] = gameState.camera.viewCenter;
    expect(-Math.sin(yaw)).toBeCloseTo(1); // heading +x (east)
    expect(gameState.player.position.x).toBeCloseTo(1 * WORLD_SCALE - 1); // the offset turned too
    expect(gameState.player.position.z).toBeCloseTo(3 * WORLD_SCALE - 0.5);
  });

  it("flagged: the view through L looks out of U's east face (its clip keeps the room, east of U)", async () => {
    ctx.loadPuzzle('turn-room-on');
    await jest.runAllTimersAsync();
    const l = ctx.getGates().find((x) => x.gateId === 'l');
    const view = PortalManager._createView(l, 'east');
    expect(view._clipPlane.normal.x).toBeCloseTo(1);
  });

  it('not flagged: a translation, as every older level (heading and offset kept)', async () => {
    ctx.loadPuzzle('turn-room-off');
    await jest.runAllTimersAsync();
    gameState.camera.viewCenter = [Math.PI / 2, 0];
    await stepTo(1 * WORLD_SCALE + 1, 8 * WORLD_SCALE + 0.5);
    const [yaw] = gameState.camera.viewCenter;
    expect(yaw).toBeCloseTo(Math.PI / 2);
    expect(gameState.player.position.z).toBeCloseTo(3 * WORLD_SCALE + 0.5);
    const l = ctx.getGates().find((x) => x.gateId === 'l');
    expect(PortalManager._createView(l, 'east')._clipPlane.normal.x).toBeCloseTo(-1);
  });
});
