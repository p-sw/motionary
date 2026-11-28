import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScenes, parseShowinfoTimes } from '../../src/media/ffmpeg.ts';
import { parseSrt, transcriptFor, isYoutubeUrl } from '../../src/media/youtube.ts';
import { tryJson } from '../../src/pipelines/analyze.ts';

test('parses showinfo pts times', () => {
  const s = '[Parsed_showinfo_2 @ 0x1] n:   0 pts:  12288 pts_time:1.5 duration\n[Parsed_showinfo_2] n:1 pts_time:4.25 x';
  assert.deepEqual(parseShowinfoTimes(s), [1.5, 4.25]);
});

test('buildScenes merges short scenes and caps the count', () => {
  const s = buildScenes([0.5, 3, 3.4, 8, 9, 12], 20, 1.2, 30);
  assert.ok(s.every((x) => x.end - x.start >= 1.2 || x === s[s.length - 1]));
  assert.equal(s[0].start, 0);
  assert.equal(s[s.length - 1].end, 20);
  const capped = buildScenes(Array.from({ length: 50 }, (_, i) => (i + 1) * 2), 102, 1.2, 10);
  assert.equal(capped.length, 10);
  for (let i = 1; i < capped.length; i++) assert.equal(capped[i].start, capped[i - 1].end);
});

test('parses srt and drops repeated auto-caption lines', () => {
  const srt = `1\n00:00:01,000 --> 00:00:02,000\n<c>Hello</c>\n\n2\n00:00:02,000 --> 00:00:03,000\nHello\n\n3\n00:00:03,500 --> 00:00:05,000\nWorld\n`;
  const cues = parseSrt(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].end, 3);
  assert.equal(transcriptFor(cues, 0, 3.2), 'Hello');
  assert.equal(transcriptFor(cues, 0, 10), 'Hello World');
});

test('youtube url check', () => {
  assert.ok(isYoutubeUrl('https://www.youtube.com/watch?v=abc'));
  assert.ok(isYoutubeUrl('https://youtu.be/abc'));
  assert.ok(!isYoutubeUrl('https://example.com/v'));
});

test('tryJson finds JSON in agent text', () => {
  assert.deepEqual(tryJson('{"a":1}'), { a: 1 });
  assert.deepEqual(tryJson('Here:\n```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(tryJson('Done {"a":3} ok'), { a: 3 });
  assert.equal(tryJson('nothing'), null);
});
