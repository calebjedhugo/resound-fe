/**
 * A door shows ONE staff (core/PortalView): its own. A door pass maps the
 * partner's box exactly onto this gate's, so a staff plane of the partner
 * painted into a view lands squarely on one of this gate's own planes —
 * invisible when the two faces carry the same song, a second staff the
 * moment they differ. The designer saw it as a gate began to be solved
 * ("the staff goes double", william-test gate-11): the fade is when a
 * door's views first appear. A pair's songs drift whenever one face is
 * edited (the editor leaves the partner's song alone), and another area's
 * meter or key would differ the same way.
 *
 * Rendering is three's own: the REAL WebGLRenderer over a stub GL context
 * (as doorPassDraws.test), recording the staff planes each pass draws.
 */
import { createGLStub } from '../__tests__/helpers/glStub';

// The real three, for this file's own copy of the game (loadGame)
jest.mock('three', () => jest.requireActual('three/src/Three.js'));

let THREE;
let PortalManager;
let gameState;
let beginFrame;
let updateSceneMatrices;
let renderMainView;

async function loadGame() {
  delete window.__THREE__; // three warns about a second copy
  await jest.isolateModulesAsync(async () => {
    THREE = await import('three');
    PortalManager = (await import('core/PortalManager')).default;
    gameState = (await import('core/GameState')).default;
    ({ beginFrame, updateSceneMatrices } = await import('core/sceneMatrices'));
    ({ renderMainView } = await import('core/passContext'));
  });
}

const SCREEN = { width: 640, height: 480 };

// william-test gate-11's song: ten bars of quarters with a four-note cluster
// on beat 33 — and the same song as its other face had it before that face
// was edited (F5 where the cluster is now)
const q = (pitch) => ({ pitch, length: '1/4' });
const LINE =
  'B4 B4 C5 B4 B4 A4 G4 A4 B4 A4 A4 B4 C5 D5 D5 C5 B4 B4 B4 C5 C5 D5 C5 C5 D5 D5 E5 E5 E5 D5 D5 E5'
    .split(' ')
    .map(q);
const TAIL = 'A4 B4 B4 C5 D5 C5 C5'.split(' ').map(q);
const EDITED = [...LINE, ['C5', 'D5', 'E5', 'F5'].map(q), ...TAIL];
const BEFORE_EDIT = [...LINE, q('F5'), ...TAIL];

const door = (id, x, z, gateId, song) => ({
  type: 'gate',
  id,
  facing: 'north',
  link: { puzzleId: 'door-staff', gateId },
  position: { x, y: 0, z },
  song,
});

function world(partnerSong) {
  return {
    id: 'door-staff',
    name: 'Door staff',
    difficulty: 1,
    tempo: 120,
    timeSignature: [4, 4],
    keySignature: 'C',
    playerStart: { x: 3, y: 0, z: 8 },
    tiles: [{ elevation: 0, x1: 0, z1: 0, x2: 14, z2: 10 }],
    entities: [
      door('gate-11', 3, 4, 'gate-12', EDITED),
      door('gate-12', 11, 4, 'gate-11', partnerSong),
    ],
  };
}

/**
 * Staff planes show only once their engraving arrives (none without a
 * DOM): give each gate's planes its own texture, as two different songs
 * engrave two different staves.
 */
function engraveStaves(gates) {
  for (const gate of gates) {
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    for (const child of gate.mesh.children) {
      if (child._isNotationMesh) {
        child.material.map = texture;
        child._notationOpacity = 1;
        child.scale.set(1, 0.55, 1); // ten bars: a wide, short staff
      }
    }
  }
}

/** The real renderer, recording each pass's eye and the staff planes it draws. */
function createRecordingRenderer(owners) {
  const { canvas, gl } = createGLStub(SCREEN.width, SCREEN.height);
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl });
  renderer.debug.checkShaderErrors = false;
  renderer.setSize(SCREEN.width, SCREEN.height, false);
  const passes = [];
  let current = null;
  const render = renderer.render.bind(renderer);
  renderer.render = (scene, camera) => {
    current = { camera, staves: [] };
    passes.push(current);
    render(scene, camera);
    current = null;
  };
  const draw = renderer.renderBufferDirect.bind(renderer);
  renderer.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
    if (owners.has(object)) current.staves.push(owners.get(object));
    draw(camera, scene, geometry, material, object, group);
  };
  return { renderer, passes };
}

/**
 * Enter the world, stand south of gate-11 looking at it, and let it hear
 * its song's first note: its shell starts to fade, and its door's views
 * appear through it. Returns every pass of the frames that follow.
 */
async function beginSolving(partnerSong) {
  await loadGame();
  global.fetch = jest.fn(() => Promise.resolve({ ok: false }));
  const mainScene = new THREE.Scene();
  PortalManager.initialize(mainScene);
  PortalManager.enterWorld(world(partnerSong));
  await jest.runAllTimersAsync();
  const gates = gameState.activeArea.entities.filter((e) => e.type === 'gate');
  const [gate, partner] = gates;
  engraveStaves(gates);
  const owners = new Map();
  for (const g of gates) {
    for (const child of g.mesh.children) if (child._isNotationMesh) owners.set(child, g.gateId);
  }

  const { renderer, passes } = createRecordingRenderer(owners);
  const camera = new THREE.PerspectiveCamera(75, SCREEN.width / SCREEN.height, 0.1, 500);
  camera.position.set(gate.position.x + 1, 1.8, gate.position.z + 7);
  camera.lookAt(gate.position.x, 1.5, gate.position.z);
  camera.updateMatrixWorld();
  gameState.player.position = { x: camera.position.x, y: 1.8, z: camera.position.z };
  gameState.player.elevation = 0;
  const frame = () => {
    gate.update(0.016);
    partner.update(0.016);
    beginFrame();
    updateSceneMatrices(mainScene);
    PortalManager.renderPortals(renderer, camera);
    renderer.setRenderTarget(null);
    renderMainView(renderer, mainScene, camera);
  };

  frame(); // closed: no views
  expect(passes.map((p) => p.camera)).toEqual([camera]);
  passes.length = 0;

  // The first note, right on time: a correct performance under way
  gate.capturedNotes.push({
    pitch: 'B4',
    length: '1/4',
    timestamp: Date.now(),
    sourcePosition: { ...gate.position },
  });
  gate.update(0.016);
  jest.advanceTimersByTime(300);
  for (let i = 0; i < 3; i += 1) {
    frame();
    jest.advanceTimersByTime(16);
  }
  expect(gate.solveProgress).toBeGreaterThan(0); // fading, not open
  expect(gate.isOpen).toBe(false);
  PortalManager.reset();
  return { passes, camera };
}

afterEach(() => {
  delete global.fetch;
});

describe("A door being solved shows only its own staff, never its partner's through it", () => {
  it.each([
    ['whose faces drifted apart (one face edited)', BEFORE_EDIT],
    ['whose faces carry the same song', EDITED],
  ])('a door %s', async (_, partnerSong) => {
    const { passes, camera } = await beginSolving(partnerSong);
    const doorPasses = passes.filter((p) => p.camera !== camera);
    expect(doorPasses.length).toBeGreaterThan(0); // the views appeared with the fade
    // The partner's staff never paints into this door's views...
    expect(doorPasses.flatMap((p) => p.staves)).not.toContain('gate-12');
    // ...and the gate's own staff still shows over them, in the main view
    for (const main of passes.filter((p) => p.camera === camera)) {
      expect(main.staves).toContain('gate-11');
    }
  });
});
