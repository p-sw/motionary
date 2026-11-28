import test from 'node:test';
import assert from 'node:assert/strict';
import { splitScript } from '../../../shared/narration.ts';
import { clipSegments, segmentLineRanges, segmentsScript, segmentsTechniques, segmentTimes } from '../../../shared/segments.ts';
import type { ClipSegment } from '../../../shared/types.ts';

const seg = (id: string, script: string, techniqueIds: string[] = [], photos: string[] = []): ClipSegment => ({ id, script, techniqueIds, photos });

test('rows become one scene each in the narration script; empty rows are skipped', () => {
  const segs = [seg('a', '안녕하세요. 오늘은 커피 이야기예요!'), seg('b', '   '), seg('c', '해발 1,600미터 언덕입니다\n그리고 끝.')];
  const script = segmentsScript(segs);
  assert.equal(script, '[장면 1]\n안녕하세요. 오늘은 커피 이야기예요!\n\n[장면 3]\n해발 1,600미터 언덕입니다\n그리고 끝.');
  assert.deepEqual(
    splitScript(script).map((l) => [l.text, l.sceneStart]),
    [
      ['안녕하세요.', true],
      ['오늘은 커피 이야기예요!', false],
      ['해발 1,600미터 언덕입니다', true],
      ['그리고 끝.', false],
    ],
  );
  assert.deepEqual(segmentLineRanges(segs), [
    { from: 0, to: 2 },
    { from: 2, to: 2 },
    { from: 2, to: 4 },
  ]);
});

test('each row knows where it plays in the recorded narration', () => {
  const segs = [seg('a', '첫째 문장. 둘째 문장.'), seg('b', ''), seg('c', '셋째 문장.')];
  const lines = [
    { index: 0, text: '하나.', start: 0.4, end: 1 },
    { index: 1, text: '둘.', start: 1.3, end: 2 },
    { index: 2, text: '셋.', start: 2.8, end: 3.5, sceneStart: true },
  ];
  assert.deepEqual(segmentTimes(segs, lines), [{ start: 0.4, end: 2 }, null, { start: 2.8, end: 3.5 }]);
});

test('techniques are collected in row order without repeats; old clips read as one row', () => {
  assert.deepEqual(segmentsTechniques([seg('a', '', ['t1', 't2']), seg('b', '', ['t2', 't3'])]), ['t1', 't2', 't3']);
  const old = clipSegments({ script: '대본', photos: [{ file: 'p1.jpg', name: 'p' }], techniqueIds: ['t1'] });
  assert.deepEqual(old, [{ id: 'g1', photos: ['p1.jpg'], script: '대본', techniqueIds: ['t1'] }]);
  // Same spoken lines as before, so an old clip's narration stays valid.
  assert.deepEqual(splitScript(segmentsScript(old)), splitScript('대본'));
});
