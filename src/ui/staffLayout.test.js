/** @jest-environment jsdom */

import { NotationRenderer } from 'resound-notation/NotationRenderer';
import layOutStaves from 'ui/staffLayout';

// A display-only layout: how a gate's voices share its staves.

const whole = (...pitches) => pitches.map((pitch) => ({ pitch, length: '1/1' }));
const quarters = (...pitches) => pitches.map((pitch) => ({ pitch, length: '1/4' }));
const rest = (length) => ({ rest: true, length });
const layout = (song) =>
  layOutStaves(song).voices.map(({ id, staff, clef }) => [id, staff, clef].join(' '));

describe('Staves of a song of several voices', () => {
  it('a flat song and a song of one voice pass through as they are', () => {
    const flat = quarters('C4', 'D4');
    const one = { voices: [{ id: 'v', notes: flat }] };
    expect(layOutStaves(flat)).toBe(flat);
    expect(layOutStaves(one)).toBe(one);
  });

  it('a voice above middle C and one below it make a braced grand staff', () => {
    const song = {
      voices: [
        { id: 'lo', notes: whole('B3') },
        { id: 'hi', notes: whole('C4') },
      ],
    };
    expect(layout(song)).toEqual(['hi upper treble', 'lo lower bass']);
    expect(layOutStaves(song).staffGroups).toEqual([{ type: 'brace', voiceIds: ['hi', 'lo'] }]);
  });

  it("a voice's own clef wins over its range", () => {
    const song = {
      voices: [
        { id: 'a', clef: 'bass', notes: whole('E4') },
        { id: 'b', clef: 'bass', notes: quarters('C3', 'D3', 'E3', 'F3') },
      ],
    };
    expect(layout(song)).toEqual(['a lower bass', 'b lower bass']);
    expect(layOutStaves(song).staffGroups).toBeUndefined(); // one staff: no brace
  });

  it('voices that move together become one voice of chords, each note with its own tie', () => {
    const song = {
      voices: [
        { id: 'a', notes: [{ pitch: 'F5', length: '1/2', tie: 'start' }, ...quarters('F5')] },
        { id: 'b', notes: [{ pitch: 'G4', length: '1/2' }, ...quarters('A4')] },
      ],
    };
    const { voices } = layOutStaves(song);
    expect(voices).toHaveLength(1);
    expect(voices[0]).toMatchObject({ id: 'a', staff: 'upper' });
    expect(voices[0].notes).toEqual([
      [
        { pitch: 'F5', length: '1/2', tie: 'start' },
        { pitch: 'G4', length: '1/2' },
      ],
      quarters('F5', 'A4'),
    ]);
  });

  it('a voice with a rest is never merged, nor are voices whose dots differ', () => {
    const rested = {
      voices: [
        { id: 'a', notes: [...quarters('F5'), rest('1/4')] },
        { id: 'b', notes: [...quarters('C5'), rest('1/4')] },
      ],
    };
    expect(layout(rested)).toEqual(['a upper treble', 'b upper treble']);
    const dotted = {
      voices: [
        { id: 'a', notes: [{ pitch: 'F5', length: '1/4', dotted: true }, ...whole('F5')] },
        {
          id: 'b',
          notes: [{ pitch: 'C5', length: '1/4' }, ...whole('C5'), { pitch: 'C5', length: '1/8' }],
        },
      ],
    };
    expect(layout(dotted)).toHaveLength(2);
  });

  it('two voices to a staff, the higher first (its stems up); equal ones keep their order', () => {
    const song = {
      voices: [
        { id: 'low', notes: [...quarters('C4', 'D4'), rest('1/2')] },
        { id: 'x', notes: [rest('1/2'), ...quarters('E4', 'A5')] },
        { id: 'y', notes: [rest('1/4'), ...quarters('A5', 'E4'), rest('1/4')] },
        { id: 'bass', notes: whole('C3') },
      ],
    };
    expect(layout(song)).toEqual([
      'x upper treble',
      'y upper treble',
      'low upper2 treble',
      'bass lower bass',
    ]);
  });

  it("never changes the level's own song", () => {
    const song = {
      voices: [{ notes: whole('F5') }, { notes: whole('A4') }, { notes: whole('C3') }],
    };
    const before = JSON.stringify(song);
    layOutStaves(song);
    expect(JSON.stringify(song)).toBe(before);
  });

  it('a song laid out by hand, or whose voices differ in length, is left alone', () => {
    const byHand = {
      voices: [
        { id: 'a', staff: 's', notes: whole('F5') },
        { id: 'b', notes: whole('C3') },
      ],
    };
    const uneven = { voices: [{ notes: whole('F5') }, { notes: quarters('C3') }] };
    expect(layOutStaves(byHand)).toBe(byHand);
    expect(layOutStaves(uneven)).toBe(uneven);
  });

  it('the renderer draws five voices on two staves', () => {
    const container = document.createElement('div');
    const song = {
      timeSignature: [4, 4],
      keySignature: 'C',
      voices: [
        { id: 'a', notes: whole('A5') },
        { id: 'b', notes: whole('F5') },
        { id: 'c', notes: whole('D5') },
        { id: 'd', notes: quarters('C3', 'D3', 'E3', 'F3') },
        { id: 'e', notes: whole('C2') },
      ],
    };
    const svg = new NotationRenderer({ container, width: 400 }).render(layOutStaves(song));
    expect(svg.querySelectorAll('.staff-lines')).toHaveLength(2);
  });
});
