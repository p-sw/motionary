// End-to-end: the real server with the mock ACP agent and real ffmpeg.
// Local only (slow-ish, needs ffmpeg): npm run test:e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '../..');
const PORT = 5400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${PORT}/api`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'motionary-e2e-'));

// A stand-in library folder, so clip generation doesn't refuse to start.
const lib = path.join(tmp, 'lib');
fs.mkdirSync(path.join(lib, 'core'), { recursive: true });
fs.writeFileSync(path.join(lib, 'DIRECTOR.md'), '# d');
fs.writeFileSync(path.join(lib, 'TECHNIQUE.md'), '# t');

const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, {
    method,
    headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
  return j;
};

async function waitJob(id: string) {
  for (let i = 0; i < 600; i++) {
    const j = await api('GET', `/jobs/${id}`);
    if (['done', 'error', 'cancelled'].includes(j.status)) {
      if (j.status !== 'done') {
        const log = await api('GET', `/jobs/${id}/log`);
        throw new Error(`job ${j.type} ${j.status}: ${j.error}\n${log.slice(-10).map((e: any) => e.text).join('\n')}`);
      }
      return j;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('timeout');
}

let server: ReturnType<typeof spawn>;

test.before(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(PORT),
      MOTIONARY_DATA: path.join(tmp, 'data'),
      MOTIONARY_MOCK_AGENT: path.join(serverDir, 'test/fixtures/mock-agent.mjs'),
      MOTIONARY_OPUSCAR: lib,
      MOTIONARY_TTS_FAKE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(base + '/health');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
});

test('analyze → library → create → revise → merge → revise', async () => {
  // A 9 s video with three hard cuts.
  const video = path.join(tmp, 'in.mp4');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'color=c=white:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'color=c=0x404040:s=320x180:r=24:d=3',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video,
  ]);

  // 1. Analysis
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(video)]), 'in.mp4');
  const src = await api('POST', '/sources', fd);
  await waitJob(src.jobId);
  const done = await api('GET', `/sources/${src.id}`);
  assert.equal(done.status, 'done');
  assert.equal(done.scenes.length, 3);
  const aj = await api('GET', `/jobs/${src.jobId}`);
  assert.equal(aj.progress.steps.length, 5);
  assert.equal(aj.progress.step, 4);
  const log = await api('GET', `/jobs/${src.jobId}/log`);
  assert.ok(!log.some((e: any) => /^\[download\]\s+[\d.]+%/.test(e.text) && !/100(\.0)?%/.test(e.text)));
  const techs = await api('GET', '/techniques');
  assert.equal(techs.length, 3);
  assert.ok(techs.every((t: any) => t.hasThumb && t.hasPreview));

  // Library CRUD
  const edited = await api('PUT', `/techniques/${techs[0].id}`, { name: '바뀐 이름', tags: ['a', 'b'] });
  assert.equal(edited.name, '바뀐 이름');
  const manual = await api('POST', '/techniques', { name: '직접 만든 기법', category: 'camera' });
  await api('DELETE', `/techniques/${manual.id}`);
  assert.equal((await api('GET', '/techniques')).length, 3);

  // 2. Create a clip
  const script = '[장면 1] 오늘은 우리 가족 커피 농장을 소개할게요.\n[장면 2] 해발 천육백 미터, 구름이 걸리는 언덕입니다.';
  let clip = await api('POST', '/clips', { title: '테스트 클립', script, techniqueIds: [techs[0].id, techs[1].id] });

  // The narration is recorded first; its length is the clip's length.
  clip = await api('POST', `/clips/${clip.id}/narration`);
  assert.equal(clip.narration.lines.length, 2);
  assert.ok(clip.narration.lines[1].sceneStart);
  const D = clip.narration.duration;
  assert.ok(D > 3 && D < 10, `narration ${D}`);
  clip = await api('PUT', `/clips/${clip.id}`, { sfx: [{ sound: 'builtin:pop', line: 1, offset: 0.1, volume: 1 }, { sound: 'nope', line: 0, offset: 0 }] });
  assert.equal(clip.sfx.length, 1);
  clip = await api('POST', `/clips/${clip.id}/narration`);
  const mix = await fetch(`${base}/clips/${clip.id}/narration/audio`);
  assert.equal(mix.status, 200);
  const photo = path.join(tmp, 'p.jpg');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=yellow:s=64x64', '-frames:v', '1', photo]);
  const pf = new FormData();
  pf.append('files', new Blob([fs.readFileSync(photo)]), 'photo.jpg');
  clip = await api('POST', `/clips/${clip.id}/photos`, pf);
  assert.equal(clip.photos.length, 1);
  clip = await api('POST', `/clips/${clip.id}/generate`);
  await waitJob(clip.jobId);
  clip = await api('GET', `/clips/${clip.id}`);
  assert.equal(clip.status, 'ready');
  assert.equal(clip.versions.length, 1);
  assert.equal(clip.versions[0].segments.length, 2);
  // The mock renders 3 s; Motionary holds the last frame out to the narration length.
  assert.ok(Math.abs(clip.versions[0].duration - D) < 0.1, `v1 ${clip.versions[0].duration} vs ${D}`);
  const brief = fs.readFileSync(path.join(tmp, 'data/clips', clip.id, 'project/BRIEF.md'), 'utf8');
  assert.ok(brief.includes('바뀐 이름'));
  assert.ok(brief.includes(`exactly ${D.toFixed(2)} s`));
  assert.ok(brief.includes('구름이 걸리는 언덕입니다.'));
  const timing = JSON.parse(fs.readFileSync(path.join(tmp, 'data/clips', clip.id, 'project/narration/narration.json'), 'utf8'));
  assert.equal(timing.soundEffects.length, 1);

  // Revise with a time note
  clip = await api('POST', `/clips/${clip.id}/revise`, { notes: [{ start: 1.2, text: '글자를 더 크게' }] });
  await waitJob(clip.jobId);
  clip = await api('GET', `/clips/${clip.id}`);
  assert.equal(clip.versions.length, 2);
  assert.ok(Math.abs(clip.versions[1].duration - D) < 0.1);
  assert.ok(fs.existsSync(path.join(tmp, 'data/clips', clip.id, 'project/revisions/r01/NOTES.md')));

  // 3. Merge the clip twice with a crossfade
  let seq = await api('POST', '/sequences', { title: '합치기', clipIds: [clip.id, clip.id] });
  seq = await api('PUT', `/sequences/${seq.id}`, { items: seq.items, transitions: [{ type: 'crossfade', duration: 0.5 }], output: { width: 640, height: 360, fps: 24 } });
  assert.equal(seq.layout.length, 2);
  seq = await api('POST', `/sequences/${seq.id}/render`);
  await waitJob(seq.jobId);
  seq = await api('GET', `/sequences/${seq.id}`);
  assert.equal(seq.versions.length, 1);
  assert.ok(Math.abs(seq.versions[0].duration - (2 * D - 0.5)) < 0.3, `duration ${seq.versions[0].duration}`);
  const secondStart = seq.versions[0].layout[1].start;

  // Revise: one note inside the second item (routes to the clip), one on the edit.
  seq = await api('POST', `/sequences/${seq.id}/revise`, {
    notes: [
      { start: secondStart + 1.5, text: '색을 바꿔 주세요' },
      { start: 3.6, text: '전환을 부드럽게', scope: 'sequence' },
    ],
  });
  await waitJob(seq.jobId);
  seq = await api('GET', `/sequences/${seq.id}`);
  assert.equal(seq.versions.length, 2);
  clip = await api('GET', `/clips/${clip.id}`);
  assert.equal(clip.versions.length, 3);
  assert.ok(Math.abs(clip.versions[2].notes[0].start - 1.5) < 0.01); // 1.5 s into the second item
  assert.ok(seq.transitions.every((t: any) => t.type === 'crossfade' && t.duration === 0.4));

  // Sound only: re-lay narration and effects without the agent.
  clip = await api('PUT', `/clips/${clip.id}`, { sfx: [] });
  clip = await api('POST', `/clips/${clip.id}/remix`);
  await waitJob(clip.jobId);
  clip = await api('GET', `/clips/${clip.id}`);
  assert.equal(clip.versions.length, 4);
  assert.ok(Math.abs(clip.versions[3].duration - D) < 0.1);
});

test('time range → fixed slices → common + per-slice techniques → edit → sample render', async () => {
  // 9 s, a new colour every 3 s.
  const video = path.join(tmp, 'range.mp4');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=3',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video,
  ]);
  const before = (await api('GET', '/techniques')).length;

  // A bad range is refused before anything starts.
  const bad = new FormData();
  bad.append('file', new Blob([fs.readFileSync(video)]), 'range.mp4');
  bad.append('rangeStart', 'abc');
  await assert.rejects(api('POST', '/sources', bad), /시작 시간/);

  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(video)]), 'range.mp4');
  fd.append('rangeStart', '0:02');
  fd.append('rangeDuration', '6');
  fd.append('rangeInterval', '2');
  const src = await api('POST', '/sources', fd);
  assert.deepEqual(src.range, { start: 2, duration: 6, interval: 2 });
  assert.match(src.title, /0:02~0:08/);
  await waitJob(src.jobId);
  const done = await api('GET', `/sources/${src.id}`);
  assert.equal(done.status, 'done');
  assert.deepEqual(
    done.scenes.map((s: any) => [s.start, s.end]),
    [[2, 4], [4, 6], [6, 8]],
  );
  const job = await api('GET', `/jobs/${src.jobId}`);
  assert.equal(job.progress.steps[1], '구간 나누기');

  const all = await api('GET', '/techniques');
  assert.equal(all.length, before + 4);
  const mine = all.filter((t: any) => t.source?.sourceId === src.id);
  const common = mine.find((t: any) => t.role === 'common');
  assert.ok(common && common.id === done.commonTechniqueId);
  assert.deepEqual([common.source.start, common.source.end], [2, 8]);
  const slices = mine.filter((t: any) => t.role === 'segment').sort((a: any, b: any) => a.source.start - b.source.start);
  assert.equal(slices.length, 3);
  assert.deepEqual(slices.map((t: any) => t.source.start), [2, 4, 6]);
  assert.ok(mine.every((t: any) => t.hasThumb && t.hasPreview));

  // Editing the description marks it as the user's own (techniqueDoc then puts it first).
  const edited = await api('PUT', `/techniques/${slices[0].id}`, { summary: '화면이 오른쪽에서 왼쪽으로, 빠르다가 느리게' });
  assert.equal(edited.summaryEdited, true);

  // 적용결과 미리보기
  const started = await api('POST', `/techniques/${slices[0].id}/demo`, {});
  assert.equal(started.demo.status, 'queued');
  await waitJob(started.demo.jobId);
  const after = await api('GET', `/techniques/${slices[0].id}`);
  assert.equal(after.demo.status, 'ready');
  assert.equal(after.demo.summary, '화면이 오른쪽에서 왼쪽으로, 빠르다가 느리게');
  const demo = await fetch(`${base}/techniques/${slices[0].id}/demo.mp4`);
  assert.equal(demo.status, 200);
});
