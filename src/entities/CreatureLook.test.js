/**
 * The hushed look: a hushed creature is a small, still pebble on the floor in
 * its OWN colour (its song's pitches alone), with no halo and no light,
 * breathing slowly; and the open gate that hushed it shows its edges once in
 * that colour.
 */
import gameState from 'core/GameState';
import PortalManager from 'core/PortalManager';
import PuzzleLoader from 'core/PuzzleLoader';
import CreatureLook from 'entities/CreatureLook';
import Gate from 'entities/Gate';
import { CREATURE_HOVER_HEIGHT, WORLD_SCALE } from 'core/constants';
import { messiaenColourCached, midiOf } from 'core/messiaenColour';

const S = 1.2;
const strength = (look) => look.lightInto(new Float32Array(4), new Float32Array(3), 0);
const run = (look, seconds, sounding = false) => {
  for (let t = 0; t < seconds; t += 0.016) look.update(0.016, sounding, null, null);
};

describe('The hushed look', () => {
  it('a still pebble on the floor: smaller, flatter, no halo, no light, frozen swirl', () => {
    const look = new CreatureLook(S);
    look.noteOn();
    run(look, 0.5, true);
    expect(look.halo.visible).toBe(true);
    look.setHushed(true);
    run(look, 3);
    expect(look.hushed).toBe(true);
    expect(look.body.scale.x).toBeCloseTo(0.65 * S, 2);
    expect(look.body.scale.y).toBeCloseTo(0.52 * S, 2);
    expect(look.float.position.y).toBeCloseTo(-(S + CREATURE_HOVER_HEIGHT) + 0.52 * S + 0.05, 2);
    expect(look.halo.visible).toBe(false);
    expect(strength(look)).toBe(0);
    const u = look._uniforms;
    expect(u.uExcite.value).toBeGreaterThanOrEqual(0.9 - 1e-6);
    const t0 = u.uTime.value;
    run(look, 0.5);
    expect(u.uTime.value).toBe(t0);
  });

  it('breathes between 0.6 and 0.95 of its lightness over 3.2 s', () => {
    const look = new CreatureLook(S);
    look.setHushed(true, true);
    const ratios = [];
    for (let t = 0; t < 3.3; t += 0.016) {
      look.update(0.016, false, null, null);
      ratios.push(look._uniforms.uLum.value / look._lum);
    }
    expect(Math.min(...ratios)).toBeGreaterThan(0.599);
    expect(Math.min(...ratios)).toBeLessThan(0.61);
    expect(Math.max(...ratios)).toBeLessThan(0.951);
    expect(Math.max(...ratios)).toBeGreaterThan(0.94);
  });

  it('a resting look keeps full size and no excitement; setHushed(false) restores both', () => {
    const look = new CreatureLook(S);
    run(look, 0.5);
    expect(look._uniforms.uExcite.value).toBe(0);
    expect(look.body.scale.x).toBeCloseTo(S);
    look.setHushed(true, true);
    look.update(0.016, false, null, null);
    look.setHushed(false);
    look.update(0.016, false, null, null);
    expect(look.body.scale.x).toBeCloseTo(S);
    expect(look._uniforms.uExcite.value).toBe(0);
  });
});

describe('The look of an ambient voice (the eclipse)', () => {
  it('hangs fixed, keeps a dimmed corona while silent, and brightens as it sings', () => {
    const look = new CreatureLook(S, { ambient: true });
    const u = look._uniforms;
    expect(u.uEclipse.value).toBe(1);
    run(look, 1);
    expect(look.float.position.y).toBe(0); // no bob
    expect(look.halo.visible).toBe(true);
    expect(u.uVoice.value).toBe(0);
    const [silentHalo, silentLum] = [u.uIntensity.value, u.uLum.value];
    expect(silentHalo).toBeGreaterThan(0);
    look.noteOn();
    run(look, 0.1, true);
    expect(look.float.position.y).toBe(0);
    expect(u.uVoice.value).toBe(1);
    expect(u.uIntensity.value).toBeGreaterThan(silentHalo);
    expect(u.uLum.value).toBeGreaterThan(silentLum);
    run(look, 2);
    expect(u.uIntensity.value).toBeCloseTo(silentHalo, 2);
  });

  it('the shared materials take it one draw at a time: an ordinary creature drawn after it is no eclipse', () => {
    const ambient = new CreatureLook(S, { ambient: true });
    const ordinary = new CreatureLook(S);
    for (const look of [ambient, ordinary]) look.update(0.016, false);
    for (const part of ['body', 'halo']) {
      const { uniforms } = ambient[part].material;
      ambient[part].onBeforeRender();
      expect(uniforms.uEclipse.value).toBe(1);
      ordinary[part].onBeforeRender();
      expect(uniforms.uEclipse.value).toBe(0);
    }
    expect(ordinary.halo.visible).toBe(false); // silent: no halo, as ever
    expect(ordinary._uniforms.uExcite.value).toBe(0);
  });
});

describe('A hushed creature', () => {
  afterEach(() => PortalManager.reset());

  const room = () => {
    PortalManager.enterWorld(
      PuzzleLoader.validate({
        id: 'hush-room',
        name: 'Hush room',
        difficulty: 1,
        gridSize: 12,
        tempo: 120,
        playerStart: { x: 10, y: 0, z: 10 },
        entities: [
          {
            type: 'gate',
            id: 'g',
            position: { x: 5, y: 0, z: 3 },
            song: [{ pitch: 'C4', length: '1/4' }],
          },
        ],
      })
    );
    return ctx.getGates()[0];
  };

  it('hush() turns its look hushed, in its own song colour (never the white of one that never sang)', () => {
    room();
    const song = [
      { pitch: 'E4', length: '1/4' },
      { pitch: 'G#4', length: '1/4' },
    ];
    const c = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      song,
      interval: 64,
    });
    c.hush();
    c.update(0.016);
    expect(c.look.hushed).toBe(true);
    const own = messiaenColourCached([midiOf('E4'), midiOf('G#4')]);
    expect(own.main).not.toBeNull();
    expect(c.ownHarmony().main).toBe(own.main);
    expect(c.look._harmony).toBe(own);
  });

  it('restored from a hushed saveState it is hushed at once (no ease)', () => {
    room();
    const c = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      interval: 64,
    });
    c.hush();
    const state = c.saveState();
    const d = ctx.addCreature({
      position: { x: 6 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      interval: 64,
    });
    d.restoreState(state);
    expect(d.look._hush).toBe(1);
  });

  it('the open gate that hushed it shows its edges once, in the creature colour, then none', () => {
    const gate = room();
    gate.open();
    gate.update(0.016);
    expect(gate.mesh.material.visible).toBe(false); // an open gate: no shell
    const c = ctx.addCreature({
      position: { x: 5 * WORLD_SCALE, z: 9 * WORLD_SCALE },
      song: [{ pitch: 'D4', length: '1/4' }],
      interval: 64,
    });
    const answered = jest.spyOn(gate, 'flashHush');
    c.push(0, -4); // into the field: hushed at its edge
    expect(c.hushed).toBe(true);
    const u = gate.mesh.material.uniforms;
    expect(answered).toHaveBeenCalledTimes(1);
    expect(u.uHush.value).toBe(1);
    expect(gate.mesh.material.visible).toBe(true);
    expect(gate.mesh.material.transparent).toBe(true);
    for (let t = 0; t < Gate.HUSH_FLASH_S + 0.1; t += 0.016) gate.update(0.016);
    expect(u.uHush.value).toBe(0);
    expect(gate.mesh.material.visible).toBe(false);
    expect(gate.isOpen).toBe(true);
    expect(gameState.activeArea).toBeTruthy();
  });
});
