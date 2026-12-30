import gameState from 'core/GameState';
import CameraController from 'core/CameraController';
import { VOICE_NEAR } from 'core/constants';

// How far to one side a voice right beside an ear goes (1 = that ear alone):
// in a real room the far ear always hears some of it
const WIDTH = 0.85;

/**
 * Where a voice at `position` stands in the stereo field, for a player
 * looking along the effective camera heading (mouse offset included): -1
 * left, 0 ahead or behind, 1 right. One over the player's head, under their
 * feet or within VOICE_NEAR of them is drawn to the centre.
 * @param {{x: number, y: number, z: number}} position
 * @returns {number}
 */
export default function panOf(position) {
  const eye = gameState.player.position;
  const dx = position.x - eye.x;
  const dy = position.y - eye.y;
  const dz = position.z - eye.z;
  const [yaw] = CameraController.getView(gameState);
  // Forward is (-sin yaw, -cos yaw), so right is (cos yaw, -sin yaw)
  const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const pan = (WIDTH * right) / Math.max(Math.hypot(dx, dy, dz), VOICE_NEAR);
  return Number.isFinite(pan) ? pan : 0;
}
