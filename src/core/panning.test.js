import gameState from 'core/GameState';
import panOf from 'core/panning';

describe('Where a voice stands in the stereo field', () => {
  const look = (yaw) => {
    gameState.player.position = { x: 0, y: 1.8, z: 0 };
    gameState.camera.viewCenter = [yaw, 0];
  };
  const east = { x: 10, y: 1.8, z: 0 };

  it('turns with the player', () => {
    look(0); // north
    expect(panOf(east)).toBeGreaterThan(0.8);
    look(-Math.PI / 2); // at it
    expect(panOf(east)).toBeCloseTo(0);
    look(Math.PI); // south
    expect(panOf(east)).toBeLessThan(-0.8);
  });

  it('draws one overhead or right beside the player to the centre', () => {
    look(0);
    expect(Math.abs(panOf({ x: 0.5, y: 12, z: 0 }))).toBeLessThan(0.1);
    expect(Math.abs(panOf({ x: 0.2, y: 1.8, z: 0 }))).toBeLessThan(0.1);
  });
});
