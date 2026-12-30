import PortalManager from 'core/PortalManager';

class PausedState {
  constructor(gameState, pauseMenu) {
    this.gameState = gameState;
    this.pauseMenu = pauseMenu;
  }

  enter() {
    PortalManager.pauseWorld();
    if (this.pauseMenu) {
      this.pauseMenu.show();
    }
  }

  exit() {
    PortalManager.resumeWorld();
    if (this.pauseMenu) {
      this.pauseMenu.hide();
    }
  }
}

export default PausedState;
