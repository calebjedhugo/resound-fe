/** @jest-environment jsdom */
/**
 * The bug report dialog (ui/BugReporter): B takes the frame and the world,
 * holds the world still, and sends both with the player's words; nothing
 * typed reaches the game, and words are never lost to a failed send.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import BugReporter from 'ui/BugReporter';

const ROOM = {
  id: 'bug-room',
  name: 'Bug room',
  gridSize: 8,
  tempo: 120,
  playerStart: { x: 1, y: 0, z: 1 },
  entities: [
    {
      type: 'creature',
      position: { x: 4, y: 0, z: 4 },
      data: { song: [{ pitch: 'C4', length: '1/4' }] },
    },
    {
      type: 'gate',
      id: 'g',
      position: { x: 6, y: 0, z: 6 },
      song: [{ pitch: 'E4', length: '1/4' }],
    },
  ],
};
const renderer = {
  domElement: { width: 4, height: 3, toDataURL: () => 'data:image/png;base64,AAAA' },
};
let reporter;
let world;
let heard;
const listen = (event) => heard.push(event.code);

const press = (code, target = window, init = {}) => {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};
const box = () => document.querySelector('#bug-report textarea');
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve(); // eslint-disable-line no-await-in-loop
};

const realError = console.error;
beforeAll(() => {
  world = {
    pause: () => {
      gameState.mode = 'PAUSED';
    },
    resume: () => {
      gameState.mode = 'PLAYING';
    },
  };
  reporter = new BugReporter(world); // (one per page: it listens for good)
});
afterAll(() => {
  console.error = realError;
});

beforeEach(() => {
  PortalManager.enterWorld(JSON.parse(JSON.stringify(ROOM)));
  gameState.mode = 'PLAYING';
  heard = [];
  window.addEventListener('keydown', listen);
});
afterEach(() => {
  reporter.close();
  window.removeEventListener('keydown', listen);
  PortalManager.reset();
  gameState.reset();
  gameState.mode = 'MENU';
  delete global.fetch;
});

it('sends the words, the picture and the world, then play goes on', async () => {
  global.fetch = jest.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, folder: 'f' }) })
  );
  gameState.input.keys.forward = true;
  expect(press('KeyB').defaultPrevented).toBe(true);
  reporter.afterRender(renderer);
  expect(gameState.mode).toBe('PAUSED');
  expect(gameState.input.keys.forward).toBe(false);

  box().value = 'the gate stayed shut';
  press('Enter', box(), { metaKey: true });
  await settle();

  const [url, { body }] = global.fetch.mock.calls[0];
  const sent = JSON.parse(body);
  expect(url).toBe('/api/bug-reports');
  expect(sent.note).toBe('the gate stayed shut');
  expect(sent.screenshot).toBe('data:image/png;base64,AAAA');
  expect(sent.snapshot.world.areaId).toBe('bug-room');
  expect(sent.snapshot.areas[0].gates[0]).toMatchObject({ id: 'g', isOpen: false });
  expect(sent.snapshot.areas[0].creatures).toHaveLength(1);
  expect(box()).toBeNull();
  expect(gameState.mode).toBe('PLAYING');
});

it('keeps every key typed from the game', () => {
  press('KeyB');
  reporter.afterRender(renderer);
  heard = [];
  ['KeyP', 'KeyC', 'Space', 'KeyM'].forEach((code) => press(code, box()));
  expect(heard).toEqual([]);
  press('Escape', box());
  expect(box()).toBeNull();
  press('KeyP');
  expect(heard).toEqual(['KeyP']);
});

it('keeps the words when the report cannot be written', async () => {
  global.fetch = jest.fn(() => Promise.reject(new Error('Failed to fetch')));
  press('KeyB');
  reporter.afterRender(renderer);
  box().value = 'my words';
  await reporter.send();
  expect(box().value).toBe('my words');
  expect(document.querySelector('.bug-report-status').textContent).toContain('NOT saved');
});

it('opened from the pause menu, goes back to it', () => {
  gameState.mode = 'PAUSED';
  reporter.open();
  reporter.afterRender(renderer);
  press('Escape', box());
  expect(gameState.mode).toBe('PAUSED');
});

it('does nothing in the main menu', () => {
  gameState.mode = 'MENU';
  press('KeyB');
  reporter.afterRender(renderer);
  expect(box()).toBeNull();
});
