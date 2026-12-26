import Menu from 'ui/Menu';

class MainMenu extends Menu {
  /**
   * @param {Array} puzzles
   * @param {Function} onSelectPuzzle
   * @param {object} progressManager
   * @param {?Function} [onEditor] - dev builds: an "Editor" entry (editor mode)
   * @param {function(): object[]} [listSaves] - saved worlds, last played
   *   first (core/SaveGame): choosing one of them goes on from its save
   */
  constructor(puzzles, onSelectPuzzle, progressManager, onEditor = null, listSaves = () => []) {
    super('main-menu');
    this.onEditor = onEditor;
    this.listSaves = listSaves;
    this.savedIds = new Set();
    this.puzzles = puzzles;
    this.onSelectPuzzle = onSelectPuzzle;
    this.progressManager = progressManager;
  }

  render() {
    this.clear();

    // Title
    const title = document.createElement('h1');
    title.className = 'menu-title';
    title.textContent = 'Resound';
    this.element.appendChild(title);

    // Subtitle
    const subtitle = document.createElement('p');
    subtitle.className = 'menu-subtitle';
    subtitle.textContent = 'A Musical Puzzle Game';
    this.element.appendChild(subtitle);

    // The world last played, first: where the focus starts
    const saves = this.listSaves();
    this.savedIds = new Set(saves.map((save) => save.entryId));
    if (saves.length > 0) {
      const [{ entryId, entryName, areaId, areaName }] = saves;
      const continueButton = document.createElement('button');
      continueButton.className = 'menu-button';
      const place = areaId === entryId ? '' : ` (in ${areaName})`;
      continueButton.textContent = `Continue: ${entryName}${place}`;
      continueButton.addEventListener('click', () => this.onSelectPuzzle(entryId));
      this.element.appendChild(continueButton);
    }

    // Puzzle list container
    const puzzleContainer = document.createElement('div');
    puzzleContainer.className = 'puzzle-container';

    // Group puzzles by difficulty
    const difficultyLabels = {
      1: 'Easy',
      2: 'Medium',
      3: 'Hard',
    };

    const groupedPuzzles = {};
    this.puzzles.forEach((puzzle) => {
      const diff = puzzle.difficulty;
      if (!groupedPuzzles[diff]) {
        groupedPuzzles[diff] = [];
      }
      groupedPuzzles[diff].push(puzzle);
    });

    // Render each difficulty group
    [1, 2, 3].forEach((difficulty) => {
      const puzzles = groupedPuzzles[difficulty];
      if (!puzzles || puzzles.length === 0) return;

      const difficultySection = document.createElement('div');
      difficultySection.className = 'difficulty-section';

      const difficultyHeader = document.createElement('h2');
      difficultyHeader.className = 'difficulty-header';
      difficultyHeader.textContent = difficultyLabels[difficulty];
      difficultySection.appendChild(difficultyHeader);

      puzzles.forEach((puzzle) => {
        const puzzleItem = this.createPuzzleItem(puzzle);
        difficultySection.appendChild(puzzleItem);
      });

      puzzleContainer.appendChild(difficultySection);
    });

    this.element.appendChild(puzzleContainer);

    // Dev builds: back to the level editor (the dev app's mode switch)
    if (this.onEditor) {
      const editorButton = document.createElement('button');
      editorButton.className = 'menu-button';
      editorButton.textContent = 'Editor';
      editorButton.addEventListener('click', () => this.onEditor());
      this.element.appendChild(editorButton);
    }
  }

  createPuzzleItem(puzzle) {
    const item = document.createElement('div');
    item.className = 'puzzle-item';
    item.tabIndex = 0; // an entry the focus moves through (ui/Menu)

    const name = document.createElement('span');
    name.className = 'puzzle-name';
    name.textContent = this.savedIds.has(puzzle.id) ? `${puzzle.name} (continue)` : puzzle.name;

    item.appendChild(name);

    // Checkmark AFTER the name: "playtest-r3 ✓" — leading checkmarks read as
    // belonging to the previous row in list/reading order.
    const isComplete = this.progressManager && this.progressManager.isComplete(puzzle.id);
    if (isComplete) {
      const checkmark = document.createElement('span');
      checkmark.className = 'checkmark';
      checkmark.textContent = ' ✓';
      item.appendChild(checkmark);
    }

    item.addEventListener('click', () => {
      if (this.onSelectPuzzle) {
        this.onSelectPuzzle(puzzle.id);
      }
    });

    return item;
  }
}

export default MainMenu;
