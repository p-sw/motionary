import test from 'node:test';
import assert from 'node:assert/strict';
import { notesText } from '../../src/prompts.ts';

test('a note made on a part names it, and 추출변경 tells the agent which technique files to rebuild it with', () => {
  const text = notesText(
    [
      { id: 'a', start: 6.5, end: 12.5, text: '타이틀을 더 크게', label: 'Hero: 사이드바 타이틀', techniqueIds: ['t1'] },
      { id: 'b', start: 20, end: null, text: '', techniqueIds: ['t2'] },
      { id: 'c', start: 1, text: '색을 밝게' },
    ],
    { a: [{ path: 'revisions/r01/techniques/01-zoom.md', name: '줌 인' }], b: [{ path: 'revisions/r01/techniques/02-pop.md', name: '팝' }] },
  );
  const [a, , b, , c] = text.split('\n');
  assert.match(a, /^1\. \[0:06\.5–0:12\.5\] \(6\.50s–12\.50s\) part "Hero: 사이드바 타이틀": 타이틀을 더 크게$/);
  assert.match(text, /rebuild it with `revisions\/r01\/techniques\/01-zoom\.md` \(줌 인\)/);
  assert.match(b, /^2\. .*\(no other changes\)$/);
  assert.equal(c, '3. [0:01.0] (1.00s) 색을 밝게');
});
