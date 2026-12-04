/**
 * Enharmonic spellings (scores in C# minor bring E#, B#; other keys Cb, Fb,
 * double sharps and flats). Resound is played by EAR: every spelling is
 * read as the pitch it SOUNDS (core/pitch), so a creature singing E#4 is
 * heard as F4 by the harmony forces, its colour and every gate, and a gate
 * wanting E#5 opens for F5. Octave-exact as ever, and the octave number
 * belongs to the letter: Cb4 = B3, B#3 = C4.
 */
import HarmonyAnalyzer from 'core/HarmonyAnalyzer';
import SongMatcher from 'core/SongMatcher';
import { midiOf as colourMidiOf } from 'core/messiaenColour';
import { pitchToMidi, samePitch, pitchLabel } from 'core/pitch';

const q = (pitch, extra = {}) => ({ pitch, length: '1/4', ...extra });

describe('reading a spelling as the pitch it sounds', () => {
  it.each([
    ['E#4', 65],
    ['F4', 65],
    ['B#3', 60],
    ['C4', 60],
    ['Cb4', 59],
    ['B3', 59],
    ['Fb4', 64],
    ['F##4', 67],
    ['Bbb3', 57],
    ['Cbb5', 70],
    ['E#5', 77],
    ['C#-1', 1],
  ])('%s sounds as MIDI %i', (pitch, midi) => {
    expect(pitchToMidi(pitch)).toBe(midi);
    expect(HarmonyAnalyzer.pitchToMidi(pitch)).toBe(midi);
    expect(colourMidiOf(pitch)).toBe(midi);
  });

  it('a malformed pitch is no pitch (and the harmony still falls back to middle C)', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of ['E###4', 'H4', 'Ebbb4', 'C', '', undefined, 'C#4 ']) {
      expect(pitchToMidi(bad)).toBeNaN();
    }
    expect(HarmonyAnalyzer.pitchToMidi('H4')).toBe(60);
  });

  it('samePitch: enharmonic spellings are the same pitch, octave-exact', () => {
    expect(samePitch('E#5', 'F5')).toBe(true);
    expect(samePitch('B#3', 'C4')).toBe(true);
    expect(samePitch('Cb4', 'B3')).toBe(true);
    expect(samePitch('Cb4', 'B4')).toBe(false);
    expect(samePitch('E#5', 'F4')).toBe(false);
    // Malformed data meets only itself
    expect(samePitch('junk', 'junk')).toBe(true);
    expect(samePitch('junk', 'C4')).toBe(false);
  });

  it('names a pitch with its accidental glyphs, doubles included', () => {
    expect(pitchLabel('F#4')).toBe('F♯4');
    expect(pitchLabel('Bb3')).toBe('B♭3');
    expect(pitchLabel('F##4')).toBe('F♯♯4');
    expect(pitchLabel('Cbb5')).toBe('C♭♭5');
    expect(pitchLabel('B4')).toBe('B4');
  });
});

describe('harmony between spellings', () => {
  it('E#4 against C#4 is a major third (consonant), not a dissonance', () => {
    const interval = HarmonyAnalyzer.calculateInterval('E#4', 'C#4');
    expect(interval).toBe(4);
    expect(HarmonyAnalyzer.classifyInterval(interval)).toBe('consonant');
  });

  it('B#3 against C4 is a unison; Cb4 against B3 too', () => {
    expect(HarmonyAnalyzer.calculateInterval('B#3', 'C4')).toBe(0);
    expect(HarmonyAnalyzer.calculateInterval('Cb4', 'B3')).toBe(0);
  });
});

describe('creatures hear a spelling as it sounds', () => {
  // As Creature.test: real timers, so the singer's and the creature's notes
  // overlap between entity updates (480 bpm: a whole note is 500 ms)
  const realTimeUpdate = async (durationMs, stepMs = 16) => {
    const entityManager = ctx.getEntityManager();
    for (let i = 0; i < Math.ceil(durationMs / stepMs); i += 1) {
      const clock = ctx.getMusicalClock();
      if (clock) clock.update(stepMs / 1000);
      entityManager.update(stepMs / 1000);
      // eslint-disable-next-line no-await-in-loop, no-promise-executor-return
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  };

  const startSinging = async (pitch) => {
    ctx.startSinging([{ pitch, length: '1/1' }], 480);
    // eslint-disable-next-line no-promise-executor-return
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    jest.useRealTimers();
    ctx.stopSinging();
  });

  afterEach(() => {
    ctx.stopSinging();
    jest.useFakeTimers();
  });

  it('a creature singing C#4 is drawn to a singer of E#4 (a major third)', async () => {
    ctx.loadPuzzle('creature-enharmonic'); // the creature sings C#4, east of the player
    const creature = ctx.getCreatures()[0];
    const originalX = creature.position.x;

    await startSinging('E#4');
    await realTimeUpdate(800);

    expect(creature.position.x).toBeLessThan(originalX);
  }, 10000);

  it('a creature singing C#4 is unmoved by a singer of B##3 (its unison respelled)', async () => {
    ctx.loadPuzzle('creature-enharmonic');
    const creature = ctx.getCreatures()[0];
    const originalX = creature.position.x;

    await startSinging('B##3');
    await realTimeUpdate(800);

    expect(creature.position.x).toBeCloseTo(originalX, 1);
  }, 10000);
});

describe('gates hear a spelling as it sounds', () => {
  it('a gate wanting E#5 opens for F5', async () => {
    ctx.loadPuzzle('listening-gate-enharmonic');
    await ctx.tick(16);
    const [gate] = ctx.getGates();

    ctx.startSinging([q('F5')]);
    await ctx.advanceBeats(2);

    expect(gate.openings).toBe(1);
  });

  it('a gate wanting E#5 does not open for F4 (octave-exact)', async () => {
    ctx.loadPuzzle('listening-gate-enharmonic');
    await ctx.tick(16);
    const [gate] = ctx.getGates();

    ctx.startSinging([q('F4')]);
    await ctx.advanceBeats(4);

    expect(gate.openings).toBe(0);
  });

  it('a gate wanting C4 E4 G4 opens for B#3 Fb4 F##4 (and vice versa)', async () => {
    ctx.loadPuzzle('listening-gate-multi-note');
    await ctx.tick(16);
    const [gate] = ctx.getGates();

    ctx.startSinging([q('B#3'), q('Fb4'), q('F##4')]);
    await ctx.advanceBeats(5);

    expect(gate.openings).toBe(1);
    expect(SongMatcher.songsMatch([q('F5')], [q('E#5')])).toBe(true);
  });

  it('a chord matches in any spelling, whatever order its members arrive in', () => {
    const wanted = [q('C#4'), q('E#4'), q('G#4')];
    expect(SongMatcher.chordsMatch([q('Ab4'), q('Db4'), q('F4')], wanted)).toBe(true);
    expect(SongMatcher.chordsMatch([q('Ab4'), q('Db4'), q('F5')], wanted)).toBe(false);
  });

  it('a tie holds across an enharmonic respelling (G#4 tied into Ab4 is one note)', () => {
    const t = SongMatcher.targetTimeline([
      q('G#4', { tie: 'start' }),
      q('Ab4', { tie: 'stop' }),
      q('A4'),
    ]);
    expect(t.onsets.map((o) => o.beat)).toEqual([0, 2]);
    expect(t.onsets[0].notes[0].durationBeats).toBe(2);
  });
});
