/**
 * PortalManager Tests
 *
 * Crossing commits ON ENTRY: stepping into an OPEN linked gate teleports at
 * once — the player stands in the partner's cell at the same offset, heading
 * untouched, and every exit is plain walking in the destination. Recordings
 * persist across the seam (linked areas are one world).
 *
 * The neighbor puzzle is fetched over the network at runtime; here fetch is
 * mocked to serve the portal-b fixture.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import { CLIP_PLANE_COUNT } from 'core/passContext';
import CollisionDetector from 'core/CollisionDetector';
import { ABSORB_RANGE, WORLD_SCALE, CLOSED_DOOR_LEAK_DISTANCE } from 'core/constants';
import { getDistance } from 'core/utils';
import portalB from '../__tests__/fixtures/puzzles/portal-b.json';
import portalLiveB from '../__tests__/fixtures/puzzles/portal-live-b.json';
import portalWallsB from '../__tests__/fixtures/puzzles/portal-walls-b.json';

/** Serve /puzzles/<id>.json from the fixtures the tests link to. */
function installFetchMock(puzzles) {
  global.fetch = jest.fn((url) => {
    const match = url.match(/^\/puzzles\/([a-zA-Z0-9_-]+)\.json$/);
    const data = match && puzzles[match[1]];
    if (data) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      });
    }
    return Promise.resolve({ ok: false, statusText: 'Not Found' });
  });
}

/** Flush the async crossing kicked off by a PortalManager.update() call. */
async function flushCrossing() {
  await jest.runAllTimersAsync();
}

/** Put the player in the middle of the given grid cell. */
function placePlayerAtCell(x, z) {
  gameState.player.position = { x: x * WORLD_SCALE, y: 1.8, z: z * WORLD_SCALE };
  gameState.player.elevation = 0;
}

/** Move the player to a world position and let PortalManager react. */
async function stepTo(x, z) {
  gameState.player.position = { x, y: 1.8, z };
  gameState.player.elevation = 0;
  PortalManager.update();
  await flushCrossing();
}

/**
 * The frames doors take to open: a door's first frame writes each face
 * something may show, and the faces nothing can show yet get their first
 * write a few a frame after. Draws door passes for `camera` until every
 * panel of the active area's open doors is written (shown) — every frame
 * after is a steady one.
 */
function openingFrames(renderer, camera) {
  const waiting = () =>
    gameState.activeArea.entities.some(
      (e) =>
        e.type === 'gate' &&
        e.isOpen &&
        e.mesh &&
        e.mesh.children.some((child) => child._isPortalSurface && !child.visible)
    );
  let frames = 0;
  do {
    PortalManager.renderPortals(renderer, camera);
    frames += 1;
  } while (waiting() && frames < 20);
}

describe('PortalManager crossing', () => {
  let gate;

  beforeEach(() => {
    // Fetch mock first: loadPuzzle enters the world, which immediately
    // starts loading linked neighbors as live areas
    installFetchMock({ 'portal-b': portalB });
    ctx.loadPuzzle('portal-a');
    [gate] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('stepping INTO the open linked gate commits the crossing at once', async () => {
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // into the cell

    expect(gameState.currentPuzzle.id).toBe('portal-b');
  });

  it('a shallow toe-in past the cell edge does NOT commit (inset commit zone)', async () => {
    gate.open();

    // Inside the cell (edge at 1.5 from center) but shy of the commit zone
    // (inset by DOORWAY_COMMIT_DEPTH): boundary jitter must not teleport
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1.4);

    expect(gameState.currentPuzzle.id).toBe('portal-a');
  });

  it('lands in the partner cell at the SAME offset, heading untouched', async () => {
    gate.open();
    gameState.camera.viewCenter = [0, 0]; // heading north

    await stepTo(5 * WORLD_SCALE + 0.5, 2 * WORLD_SCALE + 1); // offset (0.5, +1)

    // Standing IN the partner's cell (5, 7) at the same offset — going in
    // means you are in the new space, heading exactly as before
    expect(gameState.currentPuzzle.id).toBe('portal-b');
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE + 0.5);
    expect(gameState.player.position.z).toBeCloseTo(7 * WORLD_SCALE + 1);
    expect(gameState.player.elevation).toBe(0);
    // Heading preserved exactly: forward = (-sin(yaw), -cos(yaw)) = (0, -1)
    const [yaw] = gameState.camera.viewCenter;
    expect(-Math.sin(yaw)).toBeCloseTo(0);
    expect(-Math.cos(yaw)).toBeCloseTo(-1);
  });

  it('leaving the doorway on the far side: the destination, plain walking', async () => {
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // in: committed
    expect(gameState.currentPuzzle.id).toBe('portal-b');

    await stepTo(5 * WORLD_SCALE, 7 * WORLD_SCALE - 2.5);

    expect(gameState.currentPuzzle.id).toBe('portal-b');
    expect(gameState.player.position.z).toBeCloseTo(7 * WORLD_SCALE - 2.5);
  });

  it('the crossing callback receives the destination puzzle AND the arrival gate', async () => {
    // The arrival gate is how the ending overlay knows to roll: a gate
    // flagged `ending: true` (the finale portal into area I) triggers it.
    const crossings = [];
    PortalManager._onCrossed = (puzzle, arrivalGate) => {
      crossings.push({ puzzleId: puzzle.id, arrivalEnding: !!(arrivalGate && arrivalGate.ending) });
    };
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    expect(crossings).toEqual([{ puzzleId: 'portal-b', arrivalEnding: false }]);
    PortalManager._onCrossed = null;
  });

  it('the creatures held persist across the seam', async () => {
    const take = { id: 'held', spec: { song: [{ pitch: 'C4', length: '1/4' }] } };
    gameState.player.inventory[0] = take;
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    expect(gameState.currentPuzzle.id).toBe('portal-b');
    expect(gameState.player.inventory[0]).toBe(take);
  });

  it('a CLOSED linked gate does not cross', async () => {
    placePlayerAtCell(5, 2);

    PortalManager.update();
    await flushCrossing();

    expect(gameState.currentPuzzle.id).toBe('portal-a');
  });

  it('standing outside the gate cell does not cross, even while open', async () => {
    gate.open();
    placePlayerAtCell(5, 4); // two cells south of the door

    PortalManager.update();
    await flushCrossing();

    expect(gameState.currentPuzzle.id).toBe('portal-a');
  });

  it('the far side lists its own linked gate, ready to cross back', async () => {
    gate.open();
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    const gates = ctx.getEntityManager().getByType('gate');

    expect(gates).toHaveLength(1);
    expect(gates[0].gateId).toBe('south-door');
    expect(gates[0].link).toEqual({ puzzleId: 'portal-a', gateId: 'north-door' });
  });

  it('a partner blocked on SOME sides still commits: the wall blocks the walk, not the door', async () => {
    const walled = JSON.parse(JSON.stringify(portalB));
    walled.entities.push({ type: 'wall', position: { x: 5, y: 0, z: 8 } }); // south of south-door
    installFetchMock({ 'portal-b': walled });
    ctx.loadPuzzle('portal-a'); // re-enter so the neighbor loads walled
    [gate] = ctx.getGates();
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE - 1); // in through the north face

    // Standing in the partner's cell at the same offset. The wall south of
    // it is now REAL geometry that simply (visibly) blocks walking that way
    // — no arrival reroute, no view snap.
    expect(gameState.currentPuzzle.id).toBe('portal-b');
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE);
    expect(gameState.player.position.z).toBeCloseTo(7 * WORLD_SCALE - 1);
  });

  it('a partner walled in on EVERY side refuses to commit: never teleport into a trap', async () => {
    const trap = JSON.parse(JSON.stringify(portalB));
    for (const cell of [
      { x: 5, z: 6 },
      { x: 5, z: 8 },
      { x: 4, z: 7 },
      { x: 6, z: 7 },
    ]) {
      trap.entities.push({ type: 'wall', position: { x: cell.x, y: 0, z: cell.z } });
    }
    installFetchMock({ 'portal-b': trap });
    ctx.loadPuzzle('portal-a'); // re-enter so the neighbor loads walled-in
    [gate] = ctx.getGates();
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    // Still home, still standing in the doorway cell — free to back out
    expect(gameState.currentPuzzle.id).toBe('portal-a');
    expect(gameState.player.position.z).toBeCloseTo(2 * WORLD_SCALE + 1);
  });

  it('a dangling link (missing partner gate) disables the door instead of crashing', async () => {
    const broken = JSON.parse(JSON.stringify(portalB));
    broken.entities = []; // partner gate gone
    installFetchMock({ 'portal-b': broken });
    ctx.loadPuzzle('portal-a'); // re-enter so the neighbor loads broken
    [gate] = ctx.getGates();
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    expect(gameState.currentPuzzle.id).toBe('portal-a');
  });
});

describe('PortalManager see-through rendering', () => {
  let gate;
  let renderer;
  let camera;

  /** Minimal stand-in for the game's WebGLRenderer (rendering is mocked). */
  function createFakeRenderer() {
    return {
      clippingPlanes: [],
      renderCalls: [],
      targets: [],
      setRenderTarget(target) {
        this.targets.push(target);
      },
      render(scene, cam) {
        this.renderCalls.push({ scene, cam, clipping: this.clippingPlanes });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
  }

  const doorwaySurface = () => gate.mesh.children.find((child) => child._isPortalSurface);

  beforeEach(async () => {
    installFetchMock({ 'portal-b': portalB });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync(); // let the neighbor area load
    [gate] = ctx.getGates();

    renderer = createFakeRenderer();
    // Player standing one cell north of the gate, looking at its doorway
    camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 1 * WORLD_SCALE } };
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('a closed linked gate shows no doorway surface and costs no render pass', () => {
    PortalManager.renderPortals(renderer, camera);

    expect(doorwaySurface()).toBeUndefined();
    expect(renderer.renderCalls).toHaveLength(0);
  });

  it('an open linked gate shows the neighbor view through its doorway', () => {
    gate.open();
    // The opening frames write every face (buffer seeding — the teleport
    // stress test); assert on the steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;
    renderer.targets.length = 0;

    PortalManager.renderPortals(renderer, camera);

    const surface = doorwaySurface();
    expect(surface).toBeDefined();
    expect(surface.visible).toBe(true);
    // Approach panel + the two (near edge-on) side panels — the doorway is
    // a box of windows; oblique sightlines hit the sides. Each pass renders
    // into the portal target then hands back to the screen.
    expect(renderer.renderCalls).toHaveLength(3);
    expect(renderer.targets[0]).not.toBeNull();
    expect(renderer.targets[renderer.targets.length - 1]).toBeNull();
  });

  it('a face nobody looks at refreshes on the stale rotor — mirrors never freeze in time', () => {
    gate.open();
    // The opening frames write every face, then steady state
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;

    // Within the stale window: steady frames render only the eligible faces
    // (3 here) — no refresh churn.
    for (let i = 0; i < 3; i += 1) {
      PortalManager.renderPortals(renderer, camera);
      expect(renderer.renderCalls).toHaveLength(3);
      renderer.renderCalls.length = 0;
    }

    // Push past STALE_MAX_FRAMES: the never-eligible north face has not
    // rendered since its warm-up and must refresh (a frozen snapshot shows
    // a closed gate as closed forever — the teleport stress test's
    // "static creature" bug).
    let extraPasses = 0;
    for (let i = 0; i < PortalManager.constructor.STALE_MAX_FRAMES + 2; i += 1) {
      PortalManager.renderPortals(renderer, camera);
      extraPasses += renderer.renderCalls.length - 3;
      renderer.renderCalls.length = 0;
    }
    expect(extraPasses).toBeGreaterThan(0);
  });

  it('the neighbor pass is clipped at the doorway plane and restores renderer state', () => {
    gate.open();

    PortalManager.renderPortals(renderer, camera);

    // A pass with no shared plane (the first frame's warm-ups) clips along
    // its own doorway plane alone — bound in both slots, like every pass
    const [shared, own] = renderer.renderCalls[0].clipping;
    expect(shared).toBe(own);
    expect(renderer.clippingPlanes).toHaveLength(0); // restored after the pass
  });

  it('the view surface hugs the INSIDE of the far panel — a wall behind the door cannot occlude it', () => {
    gate.open();

    PortalManager.renderPortals(renderer, camera);

    // North approach -> surface on the south (far) plane, 0.02 INSIDE the
    // cell edge (local +1.49 of the 1.5 half-cell): a wall standing flush in
    // the next cell sits behind it, never in front
    const surface = doorwaySurface();
    expect(surface.position.z).toBeCloseTo(1.49);
    expect(Math.abs(surface.position.z)).toBeLessThan(WORLD_SCALE / 2);
  });

  it('the pass clips ONE CELL behind the window: the arrival cell paints, deeper near-side content never does', () => {
    gate.open();

    PortalManager.renderPortals(renderer, camera);

    // North approach: window on the partner's south plane (south-door is at
    // grid (5,7) -> world z 21; window at 21 + 1.49), pulled back one cell
    // (+0.1 for the notation planes) so the partner's OWN doorway cell —
    // floor, frame walls, staff — paints into the view (clipping exactly at
    // the window left a black wedge at every threshold). Content deeper on
    // the eye side still clips (double world / sliced-creature hazard). The
    // perimeter wall one cell BEHIND the arrival cell (whose near face this
    // clip also reaches) is hidden per-pass instead — see the doorway-strip
    // test below.
    const [plane] = renderer.renderCalls[0].clipping;
    expect(plane.normal.x).toBeCloseTo(0);
    expect(plane.normal.z).toBeCloseTo(1); // partner outward: south
    // Plane passes through z = 22.49 - 3.1: normal·p + constant = 0
    expect(plane.constant).toBeCloseTo(-(7 * WORLD_SCALE + 1.49 - (WORLD_SCALE + 0.1)));
  });

  it('every panel of a door shares ONE clip plane (side windows never pop at a jamb)', () => {
    // Each panel used to clip along its OWN facing axis: the approach panel
    // sliced the neighbour at the doorway (walls at true height) while the
    // side panels sliced perpendicular, showing a full-height cross-slice.
    // Crossing a jamb popped a side panel in/out and the neighbour geometry
    // visibly jumped. All panels must now clip with the SAME plane.
    gate.open();
    // The opening frames write every face (buffer seeding — the teleport
    // stress test); assert on the steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(renderer.renderCalls.length).toBeGreaterThan(1); // approach + sides
    const planes = renderer.renderCalls.map((c) => c.clipping[0]);
    for (const plane of planes) {
      expect(plane).toBe(planes[0]); // one shared instance across all panels
    }
  });

  it('the shared clip follows the DOORWAY axis even when the eye is off to the side', () => {
    // Standing well to the side of a door (and looking back) makes a SIDE
    // panel the one the eye is most in front of. The shared clip must still
    // follow the gate's FACING axis (the wall the door sits in), NOT the
    // side panel's perpendicular axis — otherwise the neighbour is sliced
    // sideways through the wall and its geometry pops on a lateral step.
    // north-door (facing north => z-axis doorway) at grid (5,2) -> world
    // (15,6); eye far to the west and a little south of it.
    gate.open();
    const sideCamera = { position: { x: 11.5, y: 1.8, z: 9 * WORLD_SCALE } };

    PortalManager.renderPortals(renderer, sideCamera);

    expect(renderer.renderCalls.length).toBeGreaterThan(1); // a side panel is active
    const [plane] = renderer.renderCalls[0].clipping;
    // Doorway axis is Z (the north wall), so the clip normal runs along Z —
    // never along X (which a side-panel clip would use).
    expect(Math.abs(plane.normal.x)).toBeCloseTo(0);
    expect(Math.abs(plane.normal.z)).toBeCloseTo(1);
  });

  it('closing the gate hides the doorway and stops paying for the pass', () => {
    gate.open();
    // The opening frames write every face (buffer seeding — the teleport
    // stress test); assert on the steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;
    PortalManager.renderPortals(renderer, camera);
    gate.close();

    PortalManager.renderPortals(renderer, camera);

    expect(doorwaySurface().visible).toBe(false);
    expect(renderer.renderCalls).toHaveLength(3); // only the open-frame passes
  });

  it('an open gate whose neighbor has not loaded yet stays an ordinary gate', () => {
    // Neighbor fetch never resolves
    global.fetch = jest.fn(() => new Promise(() => {}));
    ctx.loadPuzzle('portal-a');
    [gate] = ctx.getGates();
    gate.open();

    PortalManager.renderPortals(renderer, camera);

    expect(doorwaySurface()).toBeUndefined();
    expect(renderer.renderCalls).toHaveLength(0);
  });

  it('a dangling link (missing partner gate) renders no doorway instead of crashing', async () => {
    const broken = JSON.parse(JSON.stringify(portalB));
    broken.entities = [];
    installFetchMock({ 'portal-b': broken });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync();
    [gate] = ctx.getGates();
    gate.open();

    PortalManager.renderPortals(renderer, camera);

    expect(doorwaySurface()).toBeUndefined();
    expect(renderer.renderCalls).toHaveLength(0);
  });

  it('after crossing, the far side gate gets its own see-through doorway', async () => {
    installFetchMock({
      'portal-a': JSON.parse(JSON.stringify(gameState.currentPuzzle)),
      'portal-b': portalB,
    });
    gate.open();
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // entry commits
    await stepTo(5 * WORLD_SCALE, 7 * WORLD_SCALE + 2.5); // step clear of the doorway
    await jest.runAllTimersAsync(); // prefetch of the way back

    [gate] = ctx.getEntityManager().getByType('gate');
    gate.open();
    // Stand south of the partner gate (grid 5,7 facing south), looking north at it
    camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 9 * WORLD_SCALE } };
    // The opening frames write every face (buffer seeding — the teleport
    // stress test); assert on the steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;
    renderer.targets.length = 0;
    PortalManager.renderPortals(renderer, camera);

    expect(doorwaySurface().visible).toBe(true);
    expect(renderer.renderCalls).toHaveLength(3); // approach + two side panels
  });
});

describe('Recursive mirrors render frame-fresh (the tunnel is never laggy)', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it("the faces a door's view shows re-render EVERY frame from its mapped eye", () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-two-pairs');
    const gates = ctx.getGates();
    for (const g of gates) g.open();
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render(scene, cam) {
        this.renderCalls.push({ scene, cam });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    // Player south of pair1-a, looking into it. Its mapped eye lands south
    // of pair1-b — where the view shows pair2-a's SOUTH face, a face the
    // player's own eye is NOT past (only its north face is).
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 7 * WORLD_SCALE } };
    openingFrames(renderer, camera); // every face written
    PortalManager.renderPortals(renderer, camera); // steady frame

    const pair2a = gates.find((g) => g.gateId === 'pair2-a');
    const south = PortalManager._views.get(pair2a).get('south');
    // Mirror-fresh THIS frame — rendered by the mirror sweep from pair1-a's
    // mapped eye, not left to the stale rotor (which lags and uses a canned
    // straight-on angle: the "laggy recursive tunnel").
    expect(PortalManager._frameId - south._freshFrame).toBe(0);
    // And it stays frame-fresh on every subsequent frame
    PortalManager.renderPortals(renderer, camera);
    expect(PortalManager._frameId - south._freshFrame).toBe(0);
  });

  it('sweeps under REAL frustum culling: chains grow from doors that drew', () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-two-pairs');
    const gates = ctx.getGates();
    for (const g of gates) g.open();
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render(scene, cam) {
        this.renderCalls.push({ scene, cam });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    // A posed camera (quaternion + fov engage the per-panel frustum cull)
    // looking into pair1-a: the sweep must key off faces that ACTUALLY
    // drew, not merely eligible ones, or an off-frustum eligible face
    // silently drops to the rotor (the depth-2 creature's dropped frames).
    const camera = {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 7 * WORLD_SCALE },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      fov: 75,
      aspect: 1,
    };
    openingFrames(renderer, camera); // every face written
    PortalManager.renderPortals(renderer, camera); // steady frame

    // pair1-a's view shows pair2-a's south face — mirror-fresh THIS frame
    // even though the player camera's frustum culls it.
    const pair2a = gates.find((g) => g.gateId === 'pair2-a');
    const south = PortalManager._views.get(pair2a).get('south');
    expect(PortalManager._frameId - south._freshFrame).toBe(0);
  });
});

describe('Every portal pass binds the same NUMBER of clip planes (2026-10-12)', () => {
  // three keys a material's shader program by its clip-plane COUNT: a
  // material drawn under one plane in one pass and two in the next
  // re-derived its program at every switch (~100 times a frame in The Star).
  // Player panels, side panels, warm-ups, the mirror sweep and the stale
  // rotor must all bind CLIP_PLANE_COUNT planes.
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('single-plane and shared+own passes alike, on every path, bind CLIP_PLANE_COUNT planes', () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-two-pairs');
    for (const g of ctx.getGates()) g.open();
    const counts = new Set();
    const kinds = new Set();
    const renderer = {
      clippingPlanes: [],
      setRenderTarget() {},
      render() {
        const planes = this.clippingPlanes;
        counts.add(planes.length);
        kinds.add(planes[0] === planes[1] ? 'own plane only' : 'shared + own');
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    // Due south of pair1-a (its view shows pair2-a: the mirror sweep runs),
    // then SE of it (the east side panel adds its own plane to the shared
    // one); enough frames at each for the stale rotor to refresh faces
    const eyes = [
      { x: 5 * WORLD_SCALE, y: 1.8, z: 7 * WORLD_SCALE },
      { x: 5 * WORLD_SCALE + 3.1, y: 1.8, z: 7 * WORLD_SCALE },
    ];
    for (const position of eyes) {
      for (let i = 0; i < PortalManager.constructor.STALE_MAX_FRAMES + 2; i += 1) {
        PortalManager.renderPortals(renderer, { position });
      }
    }

    expect(kinds).toEqual(new Set(['own plane only', 'shared + own']));
    expect([...counts]).toEqual([CLIP_PLANE_COUNT]);
    expect(renderer.clippingPlanes).toHaveLength(0); // restored after the passes
  });
});

describe('Waystone under a door mirrors to the partner face (one door, one tile)', () => {
  // portal-b with a waystone sitting ON its south-door cell (5, 7) — the
  // portal panel can only paint beyond the window plane, so without a
  // mirror the tile clips to a sliver from the approaching side.
  const portalBWithTile = {
    ...portalB,
    entities: [...portalB.entities, { type: 'waystone', position: { x: 5, y: 0, z: 7 } }],
  };

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  const mirrorsIn = (group) => group.children.filter((child) => child._isWaystoneMirror);

  it("shows the partner cell's waystone at the local face of the door", async () => {
    installFetchMock({ 'portal-b': portalBWithTile });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync(); // let the neighbor area load

    const mirrors = mirrorsIn(gameState.activeArea.group);
    expect(mirrors).toHaveLength(1);
    // At the LOCAL gate's cell (5, 2), lifted off the floor like the real tile
    expect(mirrors[0].position.x).toBeCloseTo(5 * WORLD_SCALE);
    expect(mirrors[0].position.z).toBeCloseTo(2 * WORLD_SCALE);
    expect(mirrors[0].position.y).toBeGreaterThan(0);
  });

  it('the mirror SHARES the real tile material, so the glow pulses in sync', async () => {
    installFetchMock({ 'portal-b': portalBWithTile });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync();

    const [mirror] = mirrorsIn(gameState.activeArea.group);
    const neighbor = PortalManager._areas.get('portal-b');
    const [tile] = neighbor.entityManager.getByType('waystone');
    expect(mirror.material).toBe(tile.mesh.material);
  });

  it('no waystone at the partner cell means no mirror', async () => {
    installFetchMock({ 'portal-b': portalB });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync();

    expect(mirrorsIn(gameState.activeArea.group)).toHaveLength(0);
  });

  it('crossing rebuilds mirrors without duplicating them', async () => {
    installFetchMock({ 'portal-b': portalBWithTile });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync();
    const [gate] = ctx.getGates();
    gate.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // commit the crossing

    expect(gameState.currentPuzzle.id).toBe('portal-b');
    // The active side has the REAL tile — no mirror on top of it
    expect(mirrorsIn(gameState.activeArea.group)).toHaveLength(0);
    // The old side (now the neighbor) holds exactly one mirror at its face
    const neighborA = PortalManager._areas.get('portal-a');
    expect(mirrorsIn(neighborA.group)).toHaveLength(1);
  });
});

describe('PortalManager doorway strip (perimeter wall behind the arrival cell, 2026-07-12)', () => {
  // The clip reaches a hair past the arrival floor's far edge to paint it
  // seamlessly, which also grazes the near FACE of the perimeter wall sitting
  // flush one cell behind the arrival cell — it leaked in as a thin dark strip
  // beside the opening at oblique angles ("the rectangle that shouldn't be
  // there"). That outer-shell wall is hidden for the render pass; the frame
  // walls the door SITS IN and every interior wall stay put.
  let gate;
  let neighbor;

  const wallAt = (worldX, worldZ) =>
    neighbor.entities.find(
      (e) =>
        e.type === 'wall' &&
        Math.abs(e.position.x - worldX) < 0.01 &&
        Math.abs(e.position.z - worldZ) < 0.01
    );

  beforeEach(async () => {
    installFetchMock({ 'portal-walls-b': portalWallsB });
    ctx.loadPuzzle('portal-walls-a');
    await jest.runAllTimersAsync();
    [gate] = ctx.getGates();
    neighbor = PortalManager.getArea('portal-walls-b');
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  // Does the pass drawing now draw `wall`? Every wall of an area is an
  // instance of its one wall batch; a pass leaves its eye-side walls out
  // through it (Area.hideWalls)
  const drawn = (wall) => !wall.area.isWallHidden(wall);

  /** Renderer that snapshots whether each witness wall draws, per pass. */
  function wallWatchingRenderer(walls, seen) {
    return {
      clippingPlanes: [],
      setRenderTarget() {},
      render() {
        seen.push({
          // The approach pass clips along ONE plane (shared == own, bound
          // in both slots); side panels add their own. Side panels
          // legitimately show almost nothing of walls near the doorway
          // (back-culled or clipped to slivers), so per-wall visibility is
          // asserted on the approach pass.
          isApproach: this.clippingPlanes[0] === this.clippingPlanes[1],
          behind: drawn(walls.behind),
          frame: drawn(walls.frame),
          interior: drawn(walls.interior),
        });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
  }

  /** The three witness walls around south-door (world (15,21), room at +z). */
  function witnessWalls() {
    // Behind (outer shell): (15,18). Frame (flush, the wall the door sits
    // in): (12,21). Interior (deeper into the room, beyond the window):
    // (15,27).
    const walls = { behind: wallAt(15, 18), frame: wallAt(12, 21), interior: wallAt(15, 27) };
    expect(walls.behind).toBeDefined();
    expect(walls.frame).toBeDefined();
    expect(walls.interior).toBeDefined();
    return walls;
  }

  it('an eye standing OFF the doorway hides every eye-side wall; the room beyond stays', () => {
    // From out there nothing on the eye side of the window reads as
    // enclosure: the strip wall's near face ("the rectangle that shouldn't
    // be there") and even the flush frame wall show only outside faces or
    // boundary slivers into the view. Walls beyond the window — the real
    // room — must always stay.
    const walls = witnessWalls();
    const seen = [];
    const renderer = wallWatchingRenderer(walls, seen);
    gate.open();
    // Eye north of the door and off to the side: the oblique sightline that
    // showed the strip.
    const camera = { position: { x: 3 * WORLD_SCALE, y: 1.8, z: 1 * WORLD_SCALE } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state passes that follow.
    openingFrames(renderer, camera);
    seen.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(seen.length).toBeGreaterThan(0);
    const approachPasses = seen.filter((s) => s.isApproach);
    expect(approachPasses.length).toBeGreaterThan(0);
    for (const pass of seen) {
      expect(pass.behind).toBe(false); // outer-shell wall hidden every pass
      expect(pass.frame).toBe(false); // flush wall: outside faces only from afar
    }
    for (const pass of approachPasses) {
      expect(pass.interior).toBe(true); // the room beyond the window stays
    }
    // Restored the instant the passes finish (reappears normally on crossing).
    expect(drawn(walls.behind)).toBe(true);
    expect(drawn(walls.frame)).toBe(true);
    expect(drawn(walls.interior)).toBe(true);
  });

  it('a dead-on approach keeps the arrival JAMBS at any distance — a door reads as a doorway in a wall', () => {
    // "The experience should just be that of walking through a normal
    // doorway" (ruled 2026-07-14): the flush walls flanking the arrival
    // cell line the doorway you are about to walk through. They hide only
    // for an eye standing laterally BEYOND them (outer face showing) —
    // never for one looking down the corridor.
    const walls = witnessWalls();
    const seen = [];
    const renderer = wallWatchingRenderer(walls, seen);
    gate.open();
    // Far back but dead on the door axis
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: -1 * WORLD_SCALE } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state passes that follow.
    openingFrames(renderer, camera);
    seen.length = 0;

    PortalManager.renderPortals(renderer, camera);

    const approachPasses = seen.filter((s) => s.isApproach);
    expect(approachPasses.length).toBeGreaterThan(0);
    for (const pass of seen) {
      expect(pass.behind).toBe(false); // the strip wall still hides
    }
    for (const pass of approachPasses) {
      expect(pass.frame).toBe(true); // the jambs stay
      expect(pass.interior).toBe(true);
    }
  });

  it('stepping from off the doorway onto its axis, the jambs are back on the next frame', () => {
    const walls = witnessWalls();
    const seen = [];
    const renderer = wallWatchingRenderer(walls, seen);
    gate.open();
    // ONE camera, like the player's: off to the side, then a step sideways
    // onto the door axis
    const camera = { position: { x: 3 * WORLD_SCALE, y: 1.8, z: -1 * WORLD_SCALE } };
    PortalManager.renderPortals(renderer, camera);
    PortalManager.renderPortals(renderer, camera);

    camera.position.x = 5 * WORLD_SCALE;
    seen.length = 0;
    PortalManager.renderPortals(renderer, camera);

    const approachPasses = seen.filter((s) => s.isApproach);
    expect(approachPasses.length).toBeGreaterThan(0);
    for (const pass of approachPasses) expect(pass.frame).toBe(true);
  });

  it('an eye AT the threshold keeps the flush frame walls; only strictly-behind walls hide', () => {
    // The clip overreaches one cell to the eye side precisely so the
    // arrival cell paints when you are at the door: its floor, THE WALLS
    // FRAMING IT, its staff (clipping at the window left a black wedge and
    // bare walls at grazing angles — the round-4 giveaway glitch).
    const walls = witnessWalls();
    const seen = [];
    const renderer = wallWatchingRenderer(walls, seen);
    gate.open();
    // Inside the source doorway cell, a step shy of the commit line
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 6 - 0.5 } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state passes that follow.
    openingFrames(renderer, camera);
    seen.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(seen.length).toBeGreaterThan(0);
    const approachPasses = seen.filter((s) => s.isApproach);
    expect(approachPasses.length).toBeGreaterThan(0);
    // From in the cell each panel leaves out what lies behind ITSELF: a side
    // panel shows the strip wall, as it will stand there once they cross
    // (every pass clips by one plane there: the approach's is the one that
    // hides the strip wall)
    const ahead = approachPasses.filter((pass) => !pass.behind);
    expect(ahead.length).toBeGreaterThan(0);
    for (const pass of ahead) {
      expect(pass.frame).toBe(true); // the arrival cell keeps its frame
      expect(pass.interior).toBe(true);
    }
    expect(drawn(walls.behind)).toBe(true);
    expect(drawn(walls.frame)).toBe(true);
  });
});

describe('PortalManager freestanding door (same-area teleport pair, 2026-07-14)', () => {
  // A teleport pair standing in OPEN floor has no wall defining its doorway
  // plane: the player really approaches from whichever side they are on,
  // usually perpendicular to the authored facing. Clipping along the facing
  // axis there sliced every sightline sideways — side panels went black
  // (their whole view on the clipped side) and content on the VIEWER's side
  // of the door painted into the view (the phantom creature). The shared
  // clip must follow the open face the eye is furthest beyond instead. A
  // door sitting in a wall still resolves to its facing axis (its lateral
  // faces are walled), so the jamb/side-stand behavior is unchanged.
  let doorA;

  function createFakeRenderer() {
    return {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render(scene, cam) {
        this.renderCalls.push({ scene, cam, clipping: this.clippingPlanes });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
  }

  beforeEach(() => {
    installFetchMock({});
    ctx.loadPuzzle('portal-self-walled');
    [doorA] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('the shared clip follows the side the player approaches from, not the authored facing', () => {
    doorA.open();
    const renderer = createFakeRenderer();
    // Eye due WEST of door-a (grid (5,2) -> world (15,6), facing north):
    // the real approach axis is X, perpendicular to the authored facing
    const camera = { position: { x: 2 * WORLD_SCALE, y: 1.8, z: 2 * WORLD_SCALE } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(renderer.renderCalls.length).toBeGreaterThan(1); // approach + sides
    const planes = renderer.renderCalls.map((c) => c.clipping[0]);
    for (const plane of planes) {
      expect(plane).toBe(planes[0]); // still ONE shared plane across panels
    }
    // West approach -> the clip runs along X (the west panel's own plane:
    // one cell past door-b's east exit), cutting viewer-side content out of
    // the view instead of slicing every sightline sideways
    const [plane] = planes;
    expect(Math.abs(plane.normal.x)).toBeCloseTo(1);
    expect(Math.abs(plane.normal.z)).toBeCloseTo(0);
    // Plane passes through x = door-b.x + 1.49 - (WORLD_SCALE + 0.1)
    expect(plane.constant).toBeCloseTo(-(5 * WORLD_SCALE + 1.49 - (WORLD_SCALE + 0.1)));
  });

  it('keeps the room walls: only the cell DIRECTLY behind the arrival hides, never the far perimeter', () => {
    // Old behavior hid EVERY wall past the partner's doorway plane — for a
    // freestanding door that was half the room's perimeter, and the views
    // showed black sky where real walls stand.
    const farWall = gameState.entities.find(
      (e) =>
        e.type === 'wall' && e.position.x === 5 * WORLD_SCALE && e.position.z === 9 * WORLD_SCALE
    );
    const diagWall = gameState.entities.find(
      (e) =>
        e.type === 'wall' && e.position.x === 6 * WORLD_SCALE && e.position.z === 7 * WORLD_SCALE
    );
    expect(farWall).toBeDefined(); // 3 cells behind door-b: out of the clip's reach
    expect(diagWall).toBeDefined(); // one behind AND one aside: legitimately visible

    const seen = [];
    const renderer = {
      clippingPlanes: [],
      setRenderTarget() {},
      render() {
        seen.push({
          isApproach: this.clippingPlanes[0] === this.clippingPlanes[1], // shared == own
          far: !farWall.area.isWallHidden(farWall),
          diag: !diagWall.area.isWallHidden(diagWall),
        });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    // Due NORTH of door-a: through the approach window both witness walls
    // lie BEYOND (south of door-b) — the black-sky bug hid them anyway.
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 0 } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state passes that follow.
    openingFrames(renderer, camera);
    seen.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(seen.length).toBeGreaterThan(0);
    const approachPasses = seen.filter((s) => s.isApproach);
    expect(approachPasses.length).toBeGreaterThan(0);
    for (const pass of seen) {
      expect(pass.far).toBe(true); // never the far perimeter (the black-sky bug)
    }
    // The diagonal wall is REAL content beyond the window in the approach
    // view (one cell east+south of door-b); a side panel on whose eye side
    // it falls may hide it for that pass only.
    for (const pass of approachPasses) {
      expect(pass.diag).toBe(true);
    }
  });

  it('a corner view adds each side panel its OWN junk-cutting plane beside the shared one', () => {
    // Standing SE of a freestanding door, its east panel's view looks WEST —
    // and its mapped eye can sit right next to (or inside) walls beside the
    // partner. The shared clip runs along the approach (Z) axis and cannot
    // cut that eye-side content, so a perimeter wall once painted into the
    // doorway as a giant false wall. Every side panel must ALSO clip along
    // its own axis: [shared, own].
    doorA.open();
    const renderer = createFakeRenderer();
    // SE of door-a (world (15,6)): south offset 4 dominates, east 3.1 —
    // approach resolves south, east panel still visible
    const camera = { position: { x: 18.1, y: 1.8, z: 10 } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;

    PortalManager.renderPortals(renderer, camera);

    const approach = renderer.renderCalls.filter((c) => c.clipping[0] === c.clipping[1]);
    const sides = renderer.renderCalls.filter((c) => c.clipping[0] !== c.clipping[1]);
    expect(approach.length).toBeGreaterThan(0);
    expect(sides.length).toBeGreaterThan(0);
    const [sharedPlane] = approach[0].clipping;
    expect(Math.abs(sharedPlane.normal.z)).toBeCloseTo(1); // approach axis: Z
    for (const side of sides) {
      expect(side.clipping[0]).toBe(sharedPlane); // seam consistency kept
      // The panel's own plane cuts along ITS axis — perpendicular to the
      // shared plane for the east/west panels of this door
      expect(side.clipping[1]).not.toBe(sharedPlane);
    }
    // The east panel's own plane runs along X (its exit axis)
    const eastSide = sides.find((c) => Math.abs(c.clipping[1].normal.x) > 0.9);
    expect(eastSide).toBeDefined();
  });
});

describe('PortalManager live neighbor (stage 3)', () => {
  let gate; // door-a, in the active area
  let neighbor; // the portal-live-b Area
  let partnerGate; // door-b, in the neighbor area
  let creature; // the D4 creature living in the neighbor area

  beforeEach(async () => {
    installFetchMock({ 'portal-live-b': portalLiveB });
    ctx.loadPuzzle('portal-live-a');
    await jest.runAllTimersAsync(); // let the neighbor area load live

    [gate] = ctx.getGates();
    neighbor = PortalManager.getArea('portal-live-b');
    [partnerGate] = neighbor.entityManager.getByType('gate');
    [creature] = neighbor.entityManager.getByType('creature');
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('loads the linked neighbor as a live area with real entities', () => {
    expect(neighbor).not.toBeNull();
    expect(creature).toBeDefined();
    expect(partnerGate.gateId).toBe('door-b');
  });

  it('neighbor creatures sing while the player is in the other area', async () => {
    await ctx.advanceBeats(3);

    const sang = ctx.getEmittedNotes().some((n) => n.source === creature.id);
    expect(sang).toBe(true);
  });

  it('neighbor entities never enter the active area entity list', () => {
    expect(gameState.entities).not.toContain(creature);
    expect(gameState.entities).not.toContain(partnerGate);
    expect(neighbor.entities).toContain(creature);
  });

  it('hears a neighbor through the doorway: player->gate + gate->source, leak while closed', () => {
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 4 * WORLD_SCALE });

    const walk =
      getDistance(gameState.player.position, gate.position) +
      getDistance(creature.position, partnerGate.position);

    expect(PortalManager.effectiveDistanceToPlayer(neighbor, creature.position)).toBeCloseTo(
      walk + CLOSED_DOOR_LEAK_DISTANCE
    );

    gate.open();
    expect(PortalManager.effectiveDistanceToPlayer(neighbor, creature.position)).toBeCloseTo(walk);
  });

  it("a neighbor creature is audible but NOT in the pole's reach (absorbing is per-area)", async () => {
    // Player just inside the gate cell, shy of the commit zone (entry would
    // teleport them): total doorway distance ~4.4 with the door open — well
    // inside absorb range if the creature were local
    gate.open();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 2 * WORLD_SCALE + 1.4 });

    await ctx.tick(50);

    const total =
      getDistance(gameState.player.position, gate.position) +
      getDistance(creature.position, partnerGate.position);
    expect(total).toBeLessThan(ABSORB_RANGE);
    expect(ctx.getCreaturesInRange()).not.toContain(creature);
  });

  it('one door, two faces: opening one face mirrors the other open, closing mirrors closed', async () => {
    gate.open();
    await ctx.tick(16);

    expect(partnerGate.isOpen).toBe(true);

    // Opened outright (no loop to stop): time alone never closes it
    await ctx.advanceBeats(12);
    expect(gate.isOpen).toBe(true);
    expect(partnerGate.isOpen).toBe(true);

    // Closing one face (its loop stopped) mirrors the partner closed
    gate.close();
    await ctx.tick(16);
    expect(gate.isOpen).toBe(false);
    expect(partnerGate.isOpen).toBe(false);
  });

  it('playing the shared song on one side of the CLOSED door opens both faces (leak)', async () => {
    // Let the neighbor creature's first song pass so the seam is quiet
    await ctx.advanceBeats(4);
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 3 * WORLD_SCALE });

    ctx.startSinging({ data: [{ pitch: 'C4', length: '1/4' }] });
    await ctx.advanceBeats(4);

    // Both faces opened (sung once: closed again since — no next loop)
    expect(gate.openings).toBe(1);
    expect(partnerGate.openings).toBe(1);
  });

  it('a NEIGHBOR gate never treats the player as its occupant (coordinates are per-area)', async () => {
    // door-b sits at grid (5, 7) of portal-live-b. Put the player at the SAME
    // coordinates — but in the ACTIVE area (portal-live-a). Areas have
    // independent coordinate systems, so moving "out of" those coordinates
    // must never read as walking through the neighbor's door (which would
    // wrongly consume its opening).
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 7 * WORLD_SCALE });
    partnerGate.open();
    await ctx.tick(32);
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 3 * WORLD_SCALE });
    await ctx.tick(32);

    expect(partnerGate.isOpen).toBe(true); // opened outright: nothing closes it
  });

  it('cross-seam sources reach creatures as forces aimed at the doorway', () => {
    // Start the neighbor creature's song directly: play() runs its
    // synchronous prefix, so it is observably mid-song right after the call
    // (ctx.tick can't catch this — it flushes each song to completion)
    creature.sing();
    expect(creature.instrument.playbackState.isPlaying).toBe(true);

    const sources = PortalManager.seamSourcesFor(gameState.activeArea);
    const viaDoor = sources.find((s) => s.note.pitch === 'D4');
    expect(viaDoor).toBeDefined();
    expect(viaDoor.doorPosition).toBe(gate.position);
    expect(viaDoor.extraDistance).toBeCloseTo(
      getDistance(creature.position, partnerGate.position) + CLOSED_DOOR_LEAK_DISTANCE
    );
  });

  it('cross-seam sources follow the far side from one frame to the next', () => {
    // Seam sources are gathered once per frame (every singing creature asks
    // several times a frame); a new frame starts with the world clock's tick
    creature.sing();
    const pitchD4 = (s) => s.note.pitch === 'D4';
    const before = PortalManager.seamSourcesFor(gameState.activeArea).find(pitchD4).extraDistance;

    creature.position.x += WORLD_SCALE;
    gameState.musicalClock.update(1 / 60);

    const after = PortalManager.seamSourcesFor(gameState.activeArea).find(pitchD4).extraDistance;
    expect(after).toBeCloseTo(
      getDistance(creature.position, partnerGate.position) + CLOSED_DOOR_LEAK_DISTANCE
    );
    expect(after).not.toBeCloseTo(before);
  });

  it('one clock: tempo glides toward a mismatched neighbor near its door, to the midpoint in it', async () => {
    const clock = ctx.getMusicalClock();
    const standAt = (z) => ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: z * WORLD_SCALE });

    // Far from the door (outside the gate's range): pure active-area tempo
    standAt(9);
    await ctx.advanceBeats(8);
    expect(clock.tempo).toBeCloseTo(120);

    // Put down near the door, the pulse doesn't jump: a tenth a beat at most
    standAt(4);
    await ctx.advanceBeats(0.5);
    expect(clock.tempo).toBeLessThan(120);
    expect(clock.tempo).toBeGreaterThan(120 * 0.94);

    // ...and settles between the two rooms' tempos
    await ctx.advanceBeats(8);
    const nearTempo = clock.tempo;
    expect(nearTempo).toBeLessThan(120);
    expect(nearTempo).toBeGreaterThan(90);
    await ctx.advanceBeats(2);
    expect(clock.tempo).toBeCloseTo(nearTempo, 6); // it holds while the player stands

    // In the doorway itself: half way from 120 to the neighbor's 60
    standAt(2);
    await ctx.advanceBeats(8);
    expect(clock.tempo).toBeCloseTo(90, 6);
  });

  it('crossing swaps to the SAME live neighbor: state and clock persist', async () => {
    await ctx.advanceBeats(3);
    const beatBeforeCross = ctx.getCurrentBeat();
    creature.testMarker = 'lived-before-crossing';

    gate.open();
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    expect(gameState.currentPuzzle.id).toBe('portal-live-b');
    // Same creature INSTANCE — the neighbor was not rebuilt on crossing
    const [creatureAfter] = ctx.getCreatures();
    expect(creatureAfter).toBe(creature);
    expect(creatureAfter.testMarker).toBe('lived-before-crossing');
    // One world, one clock: the beat kept running across the seam
    expect(ctx.getCurrentBeat()).toBeGreaterThanOrEqual(beatBeforeCross);
  });

  it('after crossing, the old area stays live as the new neighbor', async () => {
    gate.open();
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    const oldArea = PortalManager.getArea('portal-live-a');
    expect(oldArea).not.toBeNull();
    expect(oldArea).not.toBe(gameState.activeArea);
    expect(oldArea.entityManager.getByType('gate')).toHaveLength(1);
  });
});

describe('PortalManager same-puzzle door (in-level teleporter)', () => {
  let doorA;
  let doorB;

  beforeEach(() => {
    // Both faces live in the active area — there is no neighbor to fetch
    installFetchMock({});
    ctx.loadPuzzle('portal-self');
    [doorA, doorB] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('stepping into an OPEN face teleports to the partner gate, same puzzle', async () => {
    doorA.open();
    gameState.camera.viewCenter = [0, 0]; // heading north

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // into door-a's cell

    expect(gameState.currentPuzzle.id).toBe('portal-self');
    // Standing IN door-b's cell (5, 8) at the same offset, still heading north
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE);
    expect(gameState.player.position.z).toBeCloseTo(8 * WORLD_SCALE + 1);
    const [yaw] = gameState.camera.viewCenter;
    expect(-Math.cos(yaw)).toBeCloseTo(-1);
  });

  it('an in-level crossing keeps the same live area (no rebuild)', async () => {
    const areaBefore = gameState.activeArea;
    const entitiesBefore = gameState.entities;
    doorA.open();

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);

    expect(gameState.activeArea).toBe(areaBefore);
    expect(gameState.entities).toBe(entitiesBefore);
  });

  it('an open door nobody sings to stays open round its occupant, and once they step clear', async () => {
    doorA.open();
    await ctx.tick(16); // one door, two faces: door-b mirrors open
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // entry commits: standing in door-b

    await ctx.advanceBeats(12);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);

    await stepTo(5 * WORLD_SCALE, 8 * WORLD_SCALE + 2.5);
    await ctx.advanceBeats(12);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);

    // One face closing closes both, solid for everyone
    doorB.close();
    await ctx.tick(32);
    expect(doorA.isOpen).toBe(false);
    const atDoor = { x: 5 * WORLD_SCALE, y: 0, z: 8 * WORLD_SCALE };
    expect(CollisionDetector.checkCollision(atDoor, 0.5, 'some-creature')).toBe(true);
  });

  it('one door, two faces: opening one face mirrors the partner open', async () => {
    doorA.open();
    await ctx.tick(16);

    expect(doorB.isOpen).toBe(true);
  });

  it('the doorway occupant stands in the destination, but for the side they came in by: it shows where they were', async () => {
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render() {
        this.renderCalls.push(1);
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    await ctx.tick(16); // mirror door-b open
    // Step in: entry commits — the player now stands in door-b's cell
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1);
    const camera = { position: { ...gameState.player.position } };

    PortalManager.renderPortals(renderer, camera);

    // Ahead and to the sides the world is the real thing; behind them (they
    // walked in from the south) one panel shows the area they left, never
    // this one's wall (2026-12-27). No green shell
    const visible = doorB.mesh.children.filter((c) => c._isPortalSurface && c.visible);
    expect(visible).toHaveLength(1);
    expect(visible[0].position.z).toBeGreaterThan(0);
    expect(doorB.mesh.material.opacity).toBe(0);
  });

  it('the doorway view renders the MAIN scene (the active area lives there)', () => {
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render(scene, cam) {
        this.renderCalls.push({ scene, cam });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    // Player one cell north of door-a, looking at its doorway face
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 1 * WORLD_SCALE } };

    // The opening frames write every face (buffer seeding); assert on the
    // steady-state pass that follows.
    openingFrames(renderer, camera);
    renderer.renderCalls.length = 0;

    PortalManager.renderPortals(renderer, camera);

    expect(renderer.renderCalls).toHaveLength(3); // approach + two side panels
    // The active area's content group lives in the main scene — the
    // self-door views must render THAT scene, not the area's (empty) own scene
    for (const call of renderer.renderCalls) {
      expect(call.scene).not.toBe(gameState.activeArea.scene);
      expect(call.scene.children).toContain(gameState.activeArea.group);
    }
  });

  it('every player-visible face sees through: a corner view renders BOTH sides', () => {
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render() {
        this.renderCalls.push(1);
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    const visibleSurfaces = () =>
      doorA.mesh.children.filter((c) => c._isPortalSurface && c.visible);

    // The opening frames write all four faces (buffer seeding — the
    // teleport stress test); count fresh passes on steady frames.
    openingFrames(renderer, {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });
    renderer.renderCalls = [];

    // Straight south of the gate: the approach panel plus the two side
    // panels render FRESH (oblique rays through the cell hit the sides —
    // the doorway is a box of windows). Every face STAYS visible (a face
    // the eye is behind is front-side culled for the player, but other
    // portals' passes sample its warmed content — hiding it punched a
    // black hole into mirror sightlines).
    PortalManager.renderPortals(renderer, {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });
    expect(visibleSurfaces()).toHaveLength(4);
    expect(renderer.renderCalls).toHaveLength(3);

    // At the SOUTH-EAST corner: the two faces toward the eye render fresh
    renderer.renderCalls = [];
    PortalManager.renderPortals(renderer, {
      position: { x: 7 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });
    expect(visibleSurfaces()).toHaveLength(4);
    expect(renderer.renderCalls).toHaveLength(2);
    // Each view sits on the FAR plane of the cell, facing back at its
    // viewer: the south approach's on the north panel (-z), the east
    // approach's on the west panel (-x)
    const offsets = visibleSurfaces().map((s) => ({ x: s.position.x, z: s.position.z }));
    expect(offsets.some((o) => o.z < 0 && o.x === 0)).toBe(true);
    expect(offsets.some((o) => o.x < 0 && o.z === 0)).toBe(true);

    // Back to straight south: the full three-pass set again, no popping
    renderer.renderCalls = [];
    PortalManager.renderPortals(renderer, {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });
    expect(visibleSurfaces()).toHaveLength(4);
    expect(renderer.renderCalls).toHaveLength(3);
  });

  it('the doorway view stays live all the way to the commit point (no dead frame)', async () => {
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render() {
        this.renderCalls.push(1);
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    // The opening frames from outside build and write the door's views
    openingFrames(renderer, {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });

    // Toe INSIDE the cell, just shy of the commit point: the crossing has
    // not fired yet, and the view must still be there — the surface sits on
    // the far plane, beyond the commit point, so the camera can never
    // pierce it before the teleport
    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1.3);
    // No commit yet: the player stands where they stepped, not at door-b
    expect(gameState.player.position.z).toBeCloseTo(2 * WORLD_SCALE + 1.3);
    renderer.renderCalls = [];
    PortalManager.renderPortals(renderer, {
      position: { ...gameState.player.position },
    });

    const visible = doorA.mesh.children.filter((c) => c._isPortalSurface && c.visible);
    // Inside the cell every panel is live (the doorway is a box of windows)
    // but the one at their back, where they still stand in this area
    expect(visible).toHaveLength(3);
    expect(renderer.renderCalls).toHaveLength(3);
    expect(visible.some((c) => c.position.z > 0)).toBe(false);
    // The south approach's surface sits on the NORTH panel — 2.7 units past
    // the commit point, unreachable by an uncommitted camera
    expect(visible.some((c) => c.position.z < 0 && c.position.x === 0)).toBe(true);
  });

  it('doors seen through doors recurse: only the PARTNER end hides, and no pass samples the buffer it writes', async () => {
    // A same-area view renders the MAIN scene — which contains both ends of
    // the door. The PARTNER's surfaces hide (they sit at the mapped eye and
    // would smear stale full-view textures), but every other portal surface
    // stays visible showing LAST frame's buffer: a gate seen through a gate
    // shows its own view (recursive doorways, ruled 2026-07-14). Safe
    // because targets are double-buffered — a pass must never render a
    // scene containing a surface mapped to the very buffer it is writing
    // (GL feedback loop).
    const passes = [];
    let feedback = 0;
    let currentTarget = null;
    const renderer = {
      clippingPlanes: [],
      setRenderTarget(target) {
        currentTarget = target;
      },
      render() {
        const snap = { a: { hidden: 0, visible: 0 }, b: { hidden: 0, visible: 0 } };
        for (const [key, g] of [
          ['a', doorA],
          ['b', doorB],
        ]) {
          for (const child of g.mesh.children) {
            if (!child._isPortalSurface) continue; // eslint-disable-line no-continue
            snap[key][child.visible ? 'visible' : 'hidden'] += 1;
            if (child.visible && currentTarget && child.material.map === currentTarget.texture) {
              feedback += 1;
            }
          }
        }
        passes.push(snap);
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    await ctx.tick(16); // mirror door-b open

    // Stand where BOTH doors' views are live at once (between them). The
    // opening frames build and write both doors' views; assert on a
    // steady-state frame.
    const camera = { position: { x: 5 * WORLD_SCALE, y: 1.8, z: 5 * WORLD_SCALE } };
    openingFrames(renderer, camera);
    passes.length = 0;
    feedback = 0;
    PortalManager.renderPortals(renderer, camera);

    expect(passes.length).toBeGreaterThan(0);
    for (const snap of passes) {
      // Exactly one end is the partner: fully hidden. The other end keeps
      // its live panels visible — that is the recursion.
      const aAllHidden = snap.a.visible === 0 && snap.a.hidden > 0;
      const bAllHidden = snap.b.visible === 0 && snap.b.hidden > 0;
      expect(aAllHidden !== bAllHidden).toBe(true);
      expect((aAllHidden ? snap.b : snap.a).visible).toBeGreaterThan(0);
    }
    expect(feedback).toBe(0);
    // Restored after the passes: the surfaces still show to the player
    const anyVisible = [...doorA.mesh.children, ...doorB.mesh.children].some(
      (c) => c._isPortalSurface && c.visible
    );
    expect(anyVisible).toBe(true);
  });

  it("adjacent pair: the pass hides the door's OWN far-plane panel — it sits in the clip overreach and occluded the whole window (the black doorway, 2026-07-16)", () => {
    // A same-area door whose partner sits ONE CELL along the facing axis
    // (poc-return's warmup pair) maps the source's own far-plane panel into
    // the clip plane's one-cell overreach, square between the mapped eye
    // and the window: every pass painted the panel's own one-frame-stale
    // texture across the whole doorway, feeding back to solid black. The
    // pass must hide that panel — and ONLY surfaces inside the junk slab:
    // own surfaces elsewhere keep the recursive-doorway ruling (2026-07-14).
    PortalManager.reset();
    ctx.loadPuzzle('portal-self-adjacent');
    const [doorIn, doorOut] = ctx.getGates();

    const snaps = [];
    const renderer = {
      clippingPlanes: [],
      setRenderTarget() {},
      render() {
        const own = doorIn.mesh.children.filter((c) => c._isPortalSurface);
        const farPanelSurface = own.find((c) => c.position.z < 0 && c.position.x === 0);
        // Frame 1's warm-up passes run while faces are still being
        // materialized — skip recording until the far panel exists (the
        // primed frame 2 is what the assertions read anyway).
        if (!farPanelSurface) return;
        snaps.push({
          isApproach: this.clippingPlanes[0] === this.clippingPlanes[1], // shared == own plane
          farPanel: farPanelSurface.visible,
          ownSides: own.filter((c) => c.position.x !== 0).map((c) => c.visible),
          partnerVisible: doorOut.mesh.children.filter((c) => c._isPortalSurface && c.visible)
            .length,
        });
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorIn.open(); // door-out stays closed: only door-in's views render
    // Just off-axis south of door-in (the report's stance), looking north
    const camera = { position: { x: 5 * WORLD_SCALE - 0.1, y: 1.8, z: 6 * WORLD_SCALE + 4.1 } };
    openingFrames(renderer, camera); // the opening frames build and write the views
    snaps.length = 0;
    PortalManager.renderPortals(renderer, camera); // assert on the steady frame

    const approach = snaps.filter((s) => s.isApproach);
    expect(approach.length).toBeGreaterThan(0);
    for (const snap of approach) {
      // The own far-plane panel (one cell before the window, dead center)
      // hides — it is never legitimate content, only the feedback occluder
      expect(snap.farPanel).toBe(false);
      // Own side panels sit OUTSIDE the overreach slab: they stay, so a
      // distant own door seen through a doorway still recurses
      expect(snap.ownSides.length).toBeGreaterThan(0);
      for (const visible of snap.ownSides) expect(visible).toBe(true);
      // The partner end hides fully, as for every door
      expect(snap.partnerVisible).toBe(0);
    }
    // Restored after the passes: the panel still shows its view to the player
    const farPanel = doorIn.mesh.children.find(
      (c) => c._isPortalSurface && c.position.z < 0 && c.position.x === 0
    );
    expect(farPanel.visible).toBe(true);
  });

  it('passes skip while the doorway is outside the player view; panels stay visible (perf, 2026-07-16)', () => {
    // Every open face re-renders the whole neighbor scene each frame, even
    // with the doorway at the player's back — measured ~7ms/frame of pure
    // waste in poc-return. A camera that carries a pose (quaternion + fov +
    // aspect: the real player camera) culls each pass against its frustum;
    // the panel keeps last frame's texture and re-renders the same frame it
    // comes back on screen, before the main render draws it. Bare
    // {position} cameras (every other test here) keep the old always-render
    // behavior.
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render() {
        this.renderCalls.push(1);
      },
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    doorA.open();
    const pose = (quaternion) => ({
      // south of door-a (world (15,6)), on the approach side
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
      quaternion,
      fov: 75,
      aspect: 16 / 9,
    });

    // Facing NORTH (toward the door): passes run
    PortalManager.renderPortals(renderer, pose({ x: 0, y: 0, z: 0, w: 1 }));
    expect(renderer.renderCalls.length).toBeGreaterThan(0);

    // Facing SOUTH (door at the back): every pass skips, no scene renders
    renderer.renderCalls = [];
    PortalManager.renderPortals(renderer, pose({ x: 0, y: 1, z: 0, w: 0 }));
    expect(renderer.renderCalls).toHaveLength(0);
    // The panels are NOT hidden — they are simply off screen, still showing
    // last frame's texture for the instant the player swings back
    const visible = doorA.mesh.children.filter((c) => c._isPortalSurface && c.visible);
    expect(visible.length).toBeGreaterThan(0);

    // Swinging back: the very same call renders again (fresh before main)
    renderer.renderCalls = [];
    PortalManager.renderPortals(renderer, pose({ x: 0, y: 0, z: 0, w: 1 }));
    expect(renderer.renderCalls.length).toBeGreaterThan(0);
  });

  it('EVERY open gate sheds its shell — linked doors and plain gates alike (ruled 2026-07-11)', () => {
    const renderer = {
      clippingPlanes: [],
      renderCalls: [],
      setRenderTarget() {},
      render() {},
      getDrawingBufferSize: (size) => size.set(800, 600),
    };
    const unlinked = ctx.addGate({
      position: { x: 3 * WORLD_SCALE, z: 5 * WORLD_SCALE },
      song: [{ pitch: 'C4', length: '1/4' }],
    });
    doorA.open();
    unlinked.open();

    PortalManager.renderPortals(renderer, {
      position: { x: 5 * WORLD_SCALE, y: 1.8, z: 4 * WORLD_SCALE },
    });

    // The linked door's box vanishes — only its doorway views show
    expect(doorA.mesh.material.opacity).toBe(0);
    // A plain open gate is just as transparent: no green tint (transparency
    // IS the game's vocabulary for "open"); the notation stays.
    expect(unlinked.mesh.material.opacity).toBe(0);
    // Closing restores the solid closed look
    doorA.close();
    expect(doorA.mesh.material.opacity).toBe(1);
  });
});

describe('One door, two faces: the pair SHARES ITS EARS (ruled 2026-07-11)', () => {
  // A sound within source-range of EITHER face corrupts (and can complete)
  // the door's matching, with NO leak penalty between the two faces of the
  // same door. This is what makes a jam un-bypassable from the far side:
  // the jammer beside one face jams the door, not just the face.

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  /** live-b with its singer moved/tuned per test. */
  function loadWithSinger({ position, song, interval, audibleRange }) {
    const liveB = JSON.parse(JSON.stringify(portalLiveB));
    const singer = liveB.entities.find((e) => e.type === 'creature');
    singer.position = position;
    singer.data.song = song;
    singer.data.interval = interval;
    singer.data.audibleRange = audibleRange;
    installFetchMock({ 'portal-live-b': liveB });
    ctx.loadPuzzle('portal-live-a');
  }

  it('a note in range of the FAR face reaches the near face with no leak penalty', async () => {
    // Singer 12 units from door-b, range 15: in range of door-b, but the old
    // leak route to door-a cost 12 + 6 = 18 > 15 — the corruption never
    // crossed the seam, so the jammed door opened from the far side.
    loadWithSinger({
      position: { x: 5, y: 0, z: 3 },
      song: [{ pitch: 'D4', length: '1/4' }],
      interval: 64,
      audibleRange: 15,
    });
    await jest.runAllTimersAsync();
    const [gate] = ctx.getGates();

    await ctx.advanceBeats(2);

    // The wrong-note lockout (2026-07-16) wipes capturedNotes the moment the
    // foreign D4 is judged, so the proof it crossed the seam is the judgment
    // itself: the near face flashed and locked out.
    expect(gate.lastPhraseResult).toBeDefined();
    expect(gate.lastPhraseResult.matched).toBe(false);
    expect(gate._lockoutUntilMs).toBeGreaterThan(0);
  });

  it('a continuous singer beside the far face JAMS the door from BOTH sides', async () => {
    // The designer's ruling on the round-4 bypass: "That's a bug, I should
    // not have been able to solve that gate." A continuous singer (interval
    // == song length: no silence window, ever) beside one face must keep
    // the door closed no matter which side the song is performed on.
    loadWithSinger({
      position: { x: 5, y: 0, z: 3 },
      song: [{ pitch: 'D4', length: '1/1' }],
      interval: 4,
      audibleRange: 15,
    });
    await jest.runAllTimersAsync();
    const [gate] = ctx.getGates();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 3 * WORLD_SCALE });

    ctx.startSinging({ data: [{ pitch: 'C4', length: '1/4' }] });
    await ctx.advanceBeats(6);

    expect(gate.isOpen).toBe(false);
  });

  it('control: with the far singer OUT of its own door range, the near side opens as before', async () => {
    // Same singer, parked far from door-b (out of range even of its own
    // face): the seam carries nothing, and the near-side performance opens
    // the door.
    loadWithSinger({
      position: { x: 9, y: 0, z: 1 }, // ~20 units from door-b, range 15
      song: [{ pitch: 'D4', length: '1/1' }],
      interval: 4,
      audibleRange: 15,
    });
    await jest.runAllTimersAsync();
    const [gate] = ctx.getGates();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 3 * WORLD_SCALE });

    ctx.startSinging({ data: [{ pitch: 'C4', length: '1/4' }] });
    await ctx.advanceBeats(6);

    expect(gate.openings).toBe(1);
  });

  it('a singer on the far side opens both faces; moved out of range, both stay open', async () => {
    // A gate opened on its song stays open (2026-12-24): the singer stands
    // in area B beside door-b (3 units, heard to 15) singing the door's C4;
    // the player crosses from A into B and steps clear.
    loadWithSinger({
      position: { x: 5, y: 0, z: 6 },
      song: [{ pitch: 'C4', length: '1/4' }],
      interval: 1,
      audibleRange: 15,
    });
    await jest.runAllTimersAsync();
    const [doorA] = ctx.getGates();
    await ctx.advanceBeats(4);
    expect(doorA.isOpen).toBe(true);

    await stepTo(5 * WORLD_SCALE, 2 * WORLD_SCALE + 1); // into door-a: standing in door-b
    const areaB = PortalManager.getArea('portal-live-b');
    expect(gameState.activeArea).toBe(areaB);
    const [doorB] = areaB.entityManager.getByType('gate');
    const [singer] = areaB.entityManager.getByType('creature');
    await stepTo(5 * WORLD_SCALE, 7 * WORLD_SCALE + 5.5); // out of door-b, clear of it
    await ctx.advanceBeats(12);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);

    singer.position.x = 9 * WORLD_SCALE; // ~22 from door-b: out of range
    singer.position.z = 1 * WORLD_SCALE;
    await ctx.advanceBeats(12);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);
  });

  it('a SAME-AREA pair shares ears too: a note beside one face reaches the other', async () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-self'); // doors 18 units apart
    const [doorA, doorB] = ctx.getGates();
    // A creature 3 units from door-a, range 8: far out of door-b's direct
    // earshot (15+ units) — but the pair is one door.
    ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 1 * WORLD_SCALE },
      song: [{ pitch: 'D4', length: '1/4' }],
      interval: 64,
      audibleRange: 8,
    });

    await ctx.advanceBeats(2);

    // Judged (and lockout engaged) on BOTH faces — capturedNotes are wiped
    // at judgment time (wrong-note lockout, 2026-07-16), so the judgment is
    // the evidence the note reached each face.
    expect(doorA.lastPhraseResult).toBeDefined();
    expect(doorA.lastPhraseResult.matched).toBe(false);
    expect(doorB.lastPhraseResult).toBeDefined();
    expect(doorB.lastPhraseResult.matched).toBe(false);
  });
});

describe('PortalManager one-way same-area pair (the warm-up door)', () => {
  // Mirrors the POC warm-up vestibule: a song-locked 'vestibule' face and an
  // alwaysOpen 'hall' face, TWO cells apart in one puzzle (one free cell
  // between them). vestibule at grid (5,7) -> world z 21; hall at (5,5) ->
  // world z 15; the player spawns south of the vestibule.
  let vestibule;
  let hall;

  beforeEach(() => {
    installFetchMock({});
    ctx.loadPuzzle('portal-oneway');
    [vestibule, hall] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('crossing back through the alwaysOpen face lands INSIDE the closed partner — and the player can walk out', async () => {
    // The hall face is alwaysOpen: stepping into it (from the north) commits
    // a crossing into the VESTIBULE face, which is CLOSED. The closed box
    // must be open from within (DESIGN.md: a door is solid from outside,
    // open from within for its occupant) — Caleb got permanently wedged here.
    expect(hall.isOpen).toBe(true);
    expect(vestibule.isOpen).toBe(false);
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 5 * WORLD_SCALE - 2.5 });
    ctx.holdKey('s');
    await ctx.tick(700); // ~2.8 units south: into the hall cell, commit fires
    ctx.releaseKey('s');

    // Committed: standing in the vestibule's cell (still closed)
    expect(gameState.player.position.z).toBeGreaterThan(7 * WORLD_SCALE - 1.5);
    expect(gameState.player.position.z).toBeLessThan(7 * WORLD_SCALE + 1.5);
    expect(vestibule.isOpen).toBe(false);

    // Walk south OUT of the closed box: must not be wedged
    ctx.holdKey('s');
    await ctx.tick(800); // 3.2 units: fully clear of the cell
    ctx.releaseKey('s');

    expect(gameState.player.position.z).toBeGreaterThan(7 * WORLD_SCALE + 1.9);
  });

  it('a full round trip through the tight pair never wedges or ping-pongs', async () => {
    // Forward: open the vestibule face, walk in, arrive in the hall cell
    vestibule.open();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 7 * WORLD_SCALE + 2.5 });
    ctx.holdKey('w');
    await ctx.tick(700); // into the vestibule cell: commit -> hall cell
    ctx.releaseKey('w');
    expect(gameState.player.position.z).toBeCloseTo(5 * WORLD_SCALE - 0.3, 0);

    // Continue north, fully clear; then the vestibule's loop stops and it
    // closes (the alwaysOpen hall face stays open forever)
    ctx.holdKey('w');
    await ctx.tick(800);
    ctx.releaseKey('w');
    vestibule.close();
    await ctx.tick(32);
    expect(vestibule.isOpen).toBe(false);
    expect(hall.isOpen).toBe(true);

    // Back: step into the alwaysOpen hall face -> arrive inside the CLOSED
    // vestibule -> walk out south. The way back must always work.
    ctx.holdKey('s');
    await ctx.tick(1600); // back through the hall cell and out of the vestibule
    ctx.releaseKey('s');

    expect(gameState.currentPuzzle.id).toBe('portal-oneway');
    expect(gameState.player.position.z).toBeGreaterThan(7 * WORLD_SCALE + 1.9);
  });

  it('a creature still cannot pass a closed gate that merely contains the player', async () => {
    // The occupant exception is for the wedged OCCUPANT only — the box stays
    // solid for everyone else.
    ctx.setPlayerPosition({ x: vestibule.position.x, z: vestibule.position.z });
    expect(
      CollisionDetector.checkCollision(
        { x: vestibule.position.x, y: 0, z: vestibule.position.z },
        0.9,
        'some-creature'
      )
    ).toBe(true);
  });
});

describe('PortalManager same-area doorway sound (teleport doors are shortcuts)', () => {
  let doorA; // grid (5, 2) -> world z 6
  let doorB; // grid (5, 8) -> world z 24

  beforeEach(() => {
    installFetchMock({});
    ctx.loadPuzzle('portal-self');
    [doorA, doorB] = ctx.getGates();
  });

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  const shortcut = (source) =>
    getDistance(gameState.player.position, doorB.position) + getDistance(source, doorA.position);

  it('effectiveDistanceToPlayer takes the shorter path through the door, either way around', () => {
    // Player just south of door-b; sound source just north of door-a:
    // direct is 24 world units, the open door is a few steps
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE });
    const source = { x: 5 * WORLD_SCALE, y: 0, z: 1 * WORLD_SCALE };
    doorA.open();

    expect(PortalManager.effectiveDistanceToPlayer(gameState.activeArea, source)).toBeCloseTo(
      shortcut(source)
    );

    // Swap ends: player near door-a, source near door-b — same shortcut
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 1 * WORLD_SCALE });
    const swapped = { x: 5 * WORLD_SCALE, y: 0, z: 9 * WORLD_SCALE };
    expect(PortalManager.effectiveDistanceToPlayer(gameState.activeArea, swapped)).toBeCloseTo(
      getDistance(gameState.player.position, doorA.position) + getDistance(swapped, doorB.position)
    );
  });

  it('a closed teleport door leaks with the distance penalty', () => {
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE });
    const source = { x: 5 * WORLD_SCALE, y: 0, z: 1 * WORLD_SCALE };

    expect(PortalManager.effectiveDistanceToPlayer(gameState.activeArea, source)).toBeCloseTo(
      shortcut(source) + CLOSED_DOOR_LEAK_DISTANCE
    );
  });

  it('a creature far across the map is audible through the OPEN door', async () => {
    // Just north of door-a; direct distance to the player is 24 — well
    // beyond its 15 audible range. Through the door it is 6 away.
    const creature = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 1 * WORLD_SCALE },
      audibleRange: 15,
    });
    const volumeSpy = jest.spyOn(creature.instrument, 'updateVolume');
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE });
    doorA.open();

    await ctx.tick(32);

    const volumes = volumeSpy.mock.calls.map(([v]) => v);
    expect(Math.max(...volumes)).toBeGreaterThan(0);
  });

  it("...but is NOT in the pole's reach through the door (absorbing takes real proximity)", async () => {
    const creature = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 1 * WORLD_SCALE },
      audibleRange: 15,
    });
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE });
    doorA.open();

    await ctx.tick(32);

    expect(creature.isAbsorbable).toBe(false);
    expect(ctx.getCreaturesInRange()).not.toContain(creature);
  });
});

describe('Walked door crossings (real player input through the movement stack)', () => {
  // Unlike the stepTo tests above (which set the position directly), these
  // drive the player with held keys: movement integrates through
  // processMovement -> resolveSlide -> CollisionDetector each frame, and the
  // crossing check runs inside ctx.tick exactly as the game loop runs it.
  // Walk speed is 4 units/second, so distance = 4 * seconds.

  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('walking through the open door is ONE continuous path into the next puzzle', async () => {
    installFetchMock({ 'portal-b': portalB });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync(); // let the neighbor area load
    const [gate] = ctx.getGates();
    gameState.camera.viewCenter = [0, 0]; // heading north

    // Start 3 cells south of the door (grid 5,2 -> world z 6) and walk north
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 2 * WORLD_SCALE + 3 });
    gate.open();
    ctx.holdKey('w');
    await ctx.tick(1500); // 6 units: through the cell and out its north face
    ctx.releaseKey('w');

    expect(gameState.currentPuzzle.id).toBe('portal-b');
    // The crossing is a pure translation — minus the arrival-offset CLAMP
    // (<= ~0.15 units), which keeps the body fully inside the destination
    // cell so flush walls behind a door can never wedge the player. So a
    // 6-unit walk lands within a small tolerance of the exact translation.
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE);
    expect(gameState.player.position.z).toBeCloseTo(7 * WORLD_SCALE + 3 - 6, 0);
    expect(gameState.player.elevation).toBe(0);
    // Heading untouched: still facing north
    const [yaw] = gameState.camera.viewCenter;
    expect(-Math.sin(yaw)).toBeCloseTo(0);
    expect(-Math.cos(yaw)).toBeCloseTo(-1);
  });

  it('walking into a CLOSED linked door wall-slides along it — no crossing', async () => {
    installFetchMock({ 'portal-b': portalB });
    ctx.loadPuzzle('portal-a');
    await jest.runAllTimersAsync();

    // Just south of the closed door, pressing diagonally into it (north+west).
    // 300ms keeps the slide on the door's face (longer and the player
    // correctly rounds the box's SW corner and resumes north).
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 2 * WORLD_SCALE + 2.5 });
    ctx.holdKey('w');
    ctx.holdKey('a');
    await ctx.tick(300);
    ctx.releaseKey('w');
    ctx.releaseKey('a');

    expect(gameState.currentPuzzle.id).toBe('portal-a');
    // Z is blocked at the door face (cell edge 7.5 + player radius 0.4)...
    expect(gameState.player.position.z).toBeGreaterThanOrEqual(2 * WORLD_SCALE + 1.9);
    expect(gameState.player.position.z).toBeLessThan(2 * WORLD_SCALE + 2);
    // ...while X keeps the full 1.2 units: sliding along the wall, not sticking
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE - 1.2);
  });

  it('the occupant walks freely inside and back out; walking through consumes nothing', async () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-self');
    const [doorA, doorB] = ctx.getGates();

    // Walk in through door-a's south face: ENTRY commits — the player is now
    // standing in door-b's cell (grid 5,8 -> world z 24), stride unbroken
    doorA.open();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 2 * WORLD_SCALE + 2.5 });
    ctx.holdKey('w');
    await ctx.tick(625); // 2.5 units
    ctx.releaseKey('w');
    // (precision 0: the arrival-offset clamp trims up to ~0.15 units)
    expect(gameState.player.position.z).toBeCloseTo(8 * WORLD_SCALE, 0);

    // The occupant roams freely within the open cell — a door never closes
    // around a body
    ctx.holdKey('a');
    await ctx.tick(250); // 1 unit west, still inside the cell
    ctx.releaseKey('a');
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE - 1);
    expect(doorB.isOpen).toBe(true);

    // ...and straight back out at full stride, the way they came: at
    // door-a's own south side again (2026-12-27; it used to be door-b's).
    // Walking through consumes nothing.
    ctx.holdKey('s');
    await ctx.tick(625); // 2.5 units south
    ctx.releaseKey('s');
    expect(gameState.currentPuzzle.id).toBe('portal-self');
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE - 1);
    // (precision 0: the arrival-offset clamp trims up to ~0.15 units)
    expect(gameState.player.position.z).toBeCloseTo(2 * WORLD_SCALE + 2.5, 0);
    await ctx.tick(32);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);
  });

  it('walking on through the crossed door is plain movement — no second teleport', async () => {
    installFetchMock({});
    ctx.loadPuzzle('portal-self');
    const [doorA, doorB] = ctx.getGates();

    doorA.open();
    ctx.setPlayerPosition({ x: 5 * WORLD_SCALE, z: 2 * WORLD_SCALE + 2.5 });
    ctx.holdKey('w');
    await ctx.tick(625); // entry commits: standing in door-b's cell
    ctx.releaseKey('w');
    expect(doorB.isOpen).toBe(true);

    // Keep walking north, out door-b's far side: plain walking, no teleport,
    // stride still unbroken across the whole journey
    ctx.holdKey('w');
    await ctx.tick(750); // 3 more units
    ctx.releaseKey('w');

    expect(gameState.currentPuzzle.id).toBe('portal-self');
    expect(gameState.player.position.x).toBeCloseTo(5 * WORLD_SCALE);
    // (precision 0: the arrival-offset clamp trims up to ~0.15 units)
    expect(gameState.player.position.z).toBeCloseTo(8 * WORLD_SCALE - 3, 0);
    // Clear of the box: still open (walking through consumes nothing)
    await ctx.tick(32);
    expect(doorB.isOpen).toBe(true);
    expect(doorA.isOpen).toBe(true);
  });
});

describe('Cross-seam sound moves creatures (harmony forces through the doorway)', () => {
  afterEach(() => {
    PortalManager.reset();
    delete global.fetch;
  });

  it('an active-area creature drifts TOWARD the open door when a neighbor sings consonantly', async () => {
    // Stretch the neighbor's D4 to a whole note so the two songs overlap
    // for many frames of force integration
    const liveB = JSON.parse(JSON.stringify(portalLiveB));
    const singer = liveB.entities.find((e) => e.type === 'creature');
    singer.data.song = [{ pitch: 'D4', length: '1/1' }];
    installFetchMock({ 'portal-live-b': liveB });
    ctx.loadPuzzle('portal-live-a');
    await jest.runAllTimersAsync(); // let the neighbor area load live

    const [gate] = ctx.getGates(); // door-a at grid (5,2) -> world z 6
    // Open BEFORE the mover is there: a voice in its ear as it opened would
    // be a key of it, frozen; one set down in its field drifts freely
    gate.open();
    // Mover: in the ACTIVE area, 6 units south of the door, singing F#4 — a
    // major third above the neighbor's D4 (consonant -> attraction). Both
    // creatures start singing on the first beat.
    const mover = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 4 * WORLD_SCALE },
      song: [{ pitch: 'F#4', length: '1/1' }],
      interval: 32,
      audibleRange: 15,
    });
    const startZ = mover.position.z;

    await ctx.tick(800);

    // The pull aims at the DOORWAY, north of the mover (z decreases). The
    // singer's raw coordinates (world z 18) lie SOUTH of the mover — a force
    // naively aimed at them would drag the mover the opposite way.
    expect(mover.position.z).toBeLessThan(startZ - 0.05);
    expect(mover.position.x).toBeCloseTo(5 * WORLD_SCALE, 1);
  });
});
