/**
 * Which notes of a gate's song work, whoever sings them and whenever they
 * begin (core/phraseFollower; DESIGN.md "Right notes turn green").
 */
import PhraseFollower from 'core/phraseFollower';

const quarter = (pitch) => ({ pitch, length: '1/4' });
const LINE = ['C4', 'D4', 'E4', 'F4'];
const always = () => true;

/** Sing `[beat, pitch, source?]`s in order to a follower of `song`. */
function follow(song, sung) {
  const follower = new PhraseFollower(song);
  for (const [beat, pitch, source = 'a'] of sung) {
    follower.hear(quarter(pitch), beat, source);
  }
  return follower;
}
const pass = (at, pitches = LINE, source = 'a') => pitches.map((p, i) => [at + i, p, source]);
const right = (follower, now, stillSings = always) =>
  [...follower.view(now, stillSings).right].map((key) => Number(key.split('|')[0])).sort();

describe('Following a song', () => {
  const song = LINE.map(quarter);

  it('starts wherever the song does, and finds its place when it comes in late', () => {
    expect(follow(song, pass(7.3)).view(10.4, always).beat).toBeCloseTo(3.1);
    const late = follow(song, [[0, 'E4'], [1, 'F4'], ...pass(2)]);
    expect(late.view(3.5, always).beat).toBeCloseTo(1.5);
  });

  it('a note missing on the next pass goes dark as its beat goes by, not before', () => {
    const follower = follow(song, [...pass(0), [4, 'C4'], [5, 'D4']]);
    expect(right(follower, 5.9)).toEqual([0, 1, 2, 3]);
    expect(right(follower, 6.5)).toEqual([0, 1, 3]);
    expect(right(follower, 7.5)).toEqual([0, 1]);
  });

  it('a wrong note is red until the pass after sings the right one', () => {
    const follower = follow(song, pass(0, ['C4', 'D4', 'A4', 'F4']));
    expect(follower.view(3.5, always).wrong).toEqual([{ pitch: 'A4', beat: 2 }]);
    pass(4).forEach(([beat, pitch]) => follower.hear(quarter(pitch), beat, 'a'));
    expect(follower.view(7.5, always).wrong).toEqual([]);
    expect(right(follower, 7.5)).toEqual([0, 1, 2, 3]);
  });

  it('the bar holds its place through a stray right pitch at a wrong time', () => {
    const follower = follow(song, [...pass(0), ...pass(4)]);
    follower.hear(quarter('C4'), 7.5, 'b');
    expect(follower.view(7.6, always).beat).toBeCloseTo(3.6);
    expect(right(follower, 7.6)).toEqual([0, 1, 2, 3]);
  });

  it('two singers on one note: the song wants one, so it is not right', () => {
    const follower = follow(song, [...pass(0).slice(0, 2), [1, 'D4', 'b']]);
    expect(right(follower, 1.5)).toEqual([0]);
    expect(right(follower, 1.5, (source) => source !== 'b')).toEqual([0, 1]);
  });

  it('it keeps no singer that has gone, even one that sang nothing of the song', () => {
    const follower = follow(song, [[0, 'B5', 'gone'], ...pass(1)]);
    follower.view(4.5, (source) => source !== 'gone');
    const strangers = follow(song, [[0, 'B5', 'gone']]);
    strangers.view(0.5, () => false);
    expect(JSON.stringify([follower, strangers])).not.toContain('gone');
  });

  it('nothing of the song heard: nothing to follow', () => {
    const view = follow(song, [[0, 'B5']]).view(0.5, always);
    expect([view.right.size, view.wrong, view.beat]).toEqual([0, [], null]);
  });
});
