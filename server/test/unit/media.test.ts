import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScenes, parseFfmpegProgressTime, parseShowinfoTimes } from '../../src/media/ffmpeg.ts';
import { parseSrt, parseYtDlpProgress, transcriptFor, isYoutubeUrl } from '../../src/media/youtube.ts';
import { mergeProgress } from '../../src/jobs.ts';
import { readSceneProgress, sceneFromToolTitle, tryJson } from '../../src/pipelines/analyze.ts';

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

test('reads yt-dlp download progress lines', () => {
  assert.deepEqual(parseYtDlpProgress('[download]  45.3% of ~  12.34MiB at    2.01MiB/s ETA 00:05 (frag 3/10)'), {
    percent: 45.3,
    size: '12.34MiB',
    speed: '2.01MiB/s',
    eta: '00:05',
  });
  assert.deepEqual(parseYtDlpProgress('[download] 100% of   12.34MiB in 00:00:06 at 2.00MiB/s'), { percent: 100, size: '12.34MiB', speed: undefined, eta: undefined });
  assert.equal(parseYtDlpProgress('[download]   3.0% of Unknown size at Unknown B/s ETA Unknown')?.size, undefined);
  assert.equal(parseYtDlpProgress('[download] Destination: source.f136.mp4'), null);
  assert.equal(parseYtDlpProgress('[youtube] abc: Downloading webpage'), null);
});

test('reads ffmpeg -progress times', () => {
  assert.equal(parseFfmpegProgressTime('out_time_us=4500000'), 4.5);
  assert.equal(parseFfmpegProgressTime('out_time_ms=4500000'), 4.5);
  assert.equal(parseFfmpegProgressTime('out_time=00:01:02.500000'), 62.5);
  assert.equal(parseFfmpegProgressTime('frame=12'), null);
});

test('reads the scenes the agent finished and the scene it is looking at', () => {
  assert.deepEqual(readSceneProgress('0\n1\n1\n7\n99\n2\n', 8), [0, 1, 7, 2]);
  assert.deepEqual(readSceneProgress('', 8), []);
  assert.equal(sceneFromToolTitle('Read /tmp/s1/frames/scene_03.jpg'), 3);
  assert.equal(sceneFromToolTitle('Read scenes.json'), null);
});

test('job progress resets per-step fields on a new step', () => {
  const steps = ['a', 'b'];
  const p1 = mergeProgress(undefined, { steps, step: 0, percent: 40, detail: 'x' });
  assert.deepEqual(p1, { steps, step: 0, percent: 40, detail: 'x' });
  const p2 = mergeProgress(p1, { percent: 60 });
  assert.equal(p2.detail, 'x');
  assert.equal(p2.percent, 60);
  const p3 = mergeProgress(p2, { step: 1, current: 0, total: 3 });
  assert.deepEqual(p3, { steps, step: 1, current: 0, total: 3 });
});
