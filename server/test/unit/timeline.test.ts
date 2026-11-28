import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, locate, routeNotes, parseTime, fmtTime, effectiveTransition } from '../../../shared/timeline.ts';

const inputs = [
  { itemId: 'a', clipId: 'c1', version: 1, clipDuration: 10, trimStart: 0, trimEnd: null },
  { itemId: 'b', clipId: 'c2', version: 2, clipDuration: 8, trimStart: 2, trimEnd: 6 },
  { itemId: 'c', clipId: 'c1', version: 1, clipDuration: 10, trimStart: 5, trimEnd: null },
];

test('cuts and fades place clips back to back', () => {
  const l = computeLayout(inputs, [{ type: 'cut', duration: 0 }, { type: 'fade', duration: 0.5 }]);
  assert.deepEqual(l.map((e) => [e.start, e.end]), [[0, 10], [10, 14], [14, 19]]);
});

test('crossfades overlap the neighbours', () => {
  const l = computeLayout(inputs, [{ type: 'crossfade', duration: 1 }, { type: 'crossfade', duration: 1 }]);
  assert.deepEqual(l.map((e) => [e.start, e.end]), [[0, 10], [9, 13], [12, 17]]);
});

test('crossfade is clamped to under half the shorter clip', () => {
  assert.equal(effectiveTransition({ type: 'crossfade', duration: 5 }, 10, 4).duration, 1.95);
  assert.equal(effectiveTransition({ type: 'cut', duration: 5 }, 10, 4).duration, 0);
});

test('locate maps merged time to clip time', () => {
  const l = computeLayout(inputs, [{ type: 'cut', duration: 0 }, { type: 'cut', duration: 0 }]);
  const h = locate(l, 11)!;
  assert.equal(h.entry.itemId, 'b');
  assert.equal(h.local, 3); // trimStart 2 + 1 s in
  const h2 = locate(l, 18)!;
  assert.equal(h2.entry.itemId, 'c');
  assert.equal(h2.local, 9);
});

test('in a crossfade the incoming clip wins after the midpoint', () => {
  const l = computeLayout(inputs, [{ type: 'crossfade', duration: 1 }, { type: 'cut', duration: 0 }]);
  assert.equal(locate(l, 9.2)!.entry.itemId, 'a');
  assert.equal(locate(l, 9.8)!.entry.itemId, 'b');
});

test('routeNotes groups by clip and keeps sequence notes apart', () => {
  const l = computeLayout(inputs, [{ type: 'cut', duration: 0 }, { type: 'cut', duration: 0 }]);
  const r = routeNotes(l, [
    { id: '1', start: 1, text: 'x' },
    { id: '2', start: 11, end: 12.5, text: 'y' },
    { id: '3', start: 16, text: 'z' },
    { id: '4', start: 5, text: 'cut faster', scope: 'sequence' },
  ]);
  assert.equal(r.sequenceNotes.length, 1);
  const c1 = r.perClip.find((g) => g.clipId === 'c1')!;
  assert.deepEqual(c1.notes.map((n) => n.start), [1, 7]);
  assert.deepEqual([...c1.itemIds].sort(), ['a', 'c']);
  const c2 = r.perClip.find((g) => g.clipId === 'c2')!;
  assert.equal(c2.notes[0].start, 3);
  assert.equal(c2.notes[0].end, 4.5);
});

test('time parsing and formatting', () => {
  assert.equal(parseTime('1:23.5'), 83.5);
  assert.equal(parseTime('12'), 12);
  assert.ok(Number.isNaN(parseTime('abc')));
  assert.equal(fmtTime(83.46), '1:23.5');
});
