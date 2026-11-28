import fs from 'node:fs';
import path from 'node:path';
import { dirs, getSettings } from '../config.ts';
import { db, newId, now } from '../store.ts';
import { enqueue, isActive, type JobContext } from '../jobs.ts';
import { dropSession, runAgentTask } from '../acp/agents.ts';
import { frameAt, probe } from '../media/ffmpeg.ts';
import { run } from '../proc.ts';
import { libPath, opuscarStatus, styleExists } from '../opuscar.ts';
import { clipBrief, clipInstructions, clipRevisionPrompt, clipStartPrompt, notesText, techniqueDoc, techniqueFiles, type NoteTechniques } from '../prompts.ts';
import { techniqueDir } from './analyze.ts';
import { ensureNarration, muxClip, sfxUploadDir } from './narration.ts';
import { clipSegments, segmentsScript, segmentsTechniques } from '../../../shared/segments.ts';
import type { Clip, ClipSegment, ClipSettings, ClipVersion, TimeNote, TimelineSegment } from '../../../shared/types.ts';

export const clipDir = (id: string) => path.join(dirs.clips, id);
export const projectDir = (id: string) => path.join(clipDir(id), 'project');
export const versionsDir = (id: string) => path.join(clipDir(id), 'versions');
const pad = (n: number) => String(n).padStart(2, '0');

export const DEFAULT_CLIP_SETTINGS: ClipSettings = {
  aspect: '16:9',
  fps: 24,
  voice: true,
  narrator: '',
  subtitles: true,
  music: true,
  language: '한국어',
  direction: '',
};

export function createClip(input: Partial<Clip>): Clip {
  const s = getSettings();
  const c: Clip = {
    id: newId('c'),
    title: input.title?.trim() || '새 클립',
    script: input.script ?? '',
    photos: [],
    techniqueIds: input.techniqueIds ?? [],
    baseStyle: input.baseStyle ?? null,
    settings: { ...DEFAULT_CLIP_SETTINGS, language: s.language, ...(input.settings ?? {}) },
    narration: null,
    sfx: [],
    sfxFiles: [],
    agent: input.agent || s.defaultAgent,
    status: 'draft',
    versions: [],
    draftNotes: [],
    createdAt: now(),
    updatedAt: now(),
  };
  fs.mkdirSync(path.join(projectDir(c.id), 'assets'), { recursive: true });
  fs.mkdirSync(versionsDir(c.id), { recursive: true });
  return db.clips.put(c);
}

export function addPhoto(clipId: string, tmpPath: string, originalName: string, segmentId: string | null = null) {
  const ext = (path.extname(originalName) || '.jpg').toLowerCase();
  const c = db.clips.must(clipId);
  const file = `photo_${pad(c.photos.length + 1)}_${newId()}${ext}`;
  const dest = path.join(projectDir(clipId), 'assets', file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(tmpPath, dest);
  return db.clips.update(clipId, (v) => {
    // An older clip gets its rows the first time a photo goes into one.
    if (segmentId && !v.segments?.length) setSegments(v, clipSegments(v));
    v.photos.push({ file, name: originalName });
    if (segmentId) {
      const g = v.segments!.find((x) => x.id === segmentId);
      if (g) g.photos.push(file);
    }
  });
}

/**
 * Replaces the clip's rows (from the Create page) and rebuilds what depends on them:
 * the narration script and the list of techniques. Unknown photos and techniques are dropped.
 */
export function setSegments(c: Clip, input: unknown[]) {
  const photos = new Set(c.photos.map((p) => p.file));
  const seen = new Set<string>();
  const segs: ClipSegment[] = [];
  for (const x of input.slice(0, 200) as any[]) {
    let id = String(x?.id || '') || newId('g');
    if (seen.has(id)) id = newId('g');
    seen.add(id);
    segs.push({
      id,
      photos: (Array.isArray(x?.photos) ? x.photos.map(String) : []).filter((f: string) => photos.has(f)),
      script: String(x?.script ?? '').slice(0, 20000),
      techniqueIds: (Array.isArray(x?.techniqueIds) ? x.techniqueIds.map(String) : []).filter((t: string) => db.techniques.get(t)),
    });
  }
  c.segments = segs;
  c.script = segmentsScript(segs);
  c.techniqueIds = segmentsTechniques(segs);
}

export function removePhoto(clipId: string, file: string) {
  fs.rmSync(path.join(projectDir(clipId), 'assets', path.basename(file)), { force: true });
  return db.clips.update(clipId, (v) => {
    v.photos = v.photos.filter((p) => p.file !== file);
    for (const g of v.segments ?? []) g.photos = g.photos.filter((f) => f !== file);
  });
}

export function addSfxFile(clipId: string, tmpPath: string, originalName: string) {
  const ext = (path.extname(originalName) || '.wav').toLowerCase();
  if (!/^\.(wav|mp3|m4a|aac|aif|aiff|flac|ogg|caf)$/.test(ext)) {
    fs.rmSync(tmpPath, { force: true });
    throw Object.assign(new Error('오디오 파일(wav, mp3, m4a, aiff, flac, ogg)만 올릴 수 있어요'), { status: 400 });
  }
  const file = `sfx_${newId()}${ext}`;
  const dest = path.join(sfxUploadDir(clipId), file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(tmpPath, dest);
  return db.clips.update(clipId, (v) => (v.sfxFiles = [...(v.sfxFiles ?? []), { file, name: originalName }]));
}

export function removeSfxFile(clipId: string, file: string) {
  const name = path.basename(file);
  fs.rmSync(path.join(sfxUploadDir(clipId), name), { force: true });
  return db.clips.update(clipId, (v) => {
    v.sfxFiles = (v.sfxFiles ?? []).filter((f) => f.file !== name);
    v.sfx = (v.sfx ?? []).filter((c) => c.sound !== `file:${name}`);
  });
}

function assertIdle(c: Clip) {
  if (isActive(c.jobId)) throw Object.assign(new Error('이미 작업 중인 클립입니다'), { status: 409 });
}

export function generateClip(clipId: string): Clip {
  const c = db.clips.must(clipId);
  assertIdle(c);
  dropSession(`clip:${clipId}`);
  const job = enqueue('clip.generate', `클립 생성: ${c.title}`, clipId, (ctx) => generate(ctx, clipId));
  return db.clips.update(clipId, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
    v.agentSessionId = undefined;
  });
}

/** Re-lays the current narration and sound effects over the latest render, without the agent. */
export function remixClip(clipId: string): Clip {
  const c = db.clips.must(clipId);
  assertIdle(c);
  if (!c.versions.length || !fs.existsSync(outFile(clipId))) throw Object.assign(new Error('아직 만들어진 영상이 없습니다'), { status: 400 });
  const job = enqueue('clip.remix', `소리 다시 입히기: ${c.title}`, clipId, async (ctx) => {
    try {
      db.clips.update(clipId, (v) => (v.status = 'working'));
      await narrate(ctx, clipId);
      await saveVersion(ctx, clipId, []);
    } catch (e: any) {
      db.clips.update(clipId, (v) => {
        v.status = v.versions.length ? 'ready' : 'error';
        v.error = String(e?.message || e);
      });
      throw e;
    }
  });
  return db.clips.update(clipId, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
  });
}

export function reviseClip(clipId: string, notes: TimeNote[], opts: { onDone?: (ok: boolean) => void } = {}): Clip {
  const c = db.clips.must(clipId);
  assertIdle(c);
  if (!c.versions.length) throw Object.assign(new Error('아직 만들어진 영상이 없습니다'), { status: 400 });
  const clean = notes.filter((n) => n.text?.trim() || n.techniqueIds?.length);
  if (!clean.length) throw Object.assign(new Error('수정 내용이 없습니다'), { status: 400 });
  const job = enqueue('clip.revise', `클립 수정: ${c.title}`, clipId, async (ctx) => {
    try {
      await revise(ctx, clipId, clean);
      opts.onDone?.(true);
    } catch (e) {
      opts.onDone?.(false);
      throw e;
    }
  });
  return db.clips.update(clipId, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
  });
}

/** Writes the brief, instructions and technique skills into the agent's project folder. */
export function prepareProject(clipId: string) {
  const c = db.clips.must(clipId);
  const dir = projectDir(clipId);
  const lib = libPath();
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.rmSync(path.join(dir, 'techniques'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'techniques'), { recursive: true });
  const techs = c.techniqueIds.map((id) => db.techniques.get(id)).filter((t) => !!t);
  const refs: string[] = [];
  for (const f of techniqueFiles(techs)) {
    const thumb = path.join(techniqueDir(f.tech.id), 'thumb.jpg');
    let refRel: string | undefined;
    if (fs.existsSync(thumb)) {
      refRel = f.path.replace(/\.md$/, '.jpg');
      fs.copyFileSync(thumb, path.join(dir, refRel));
      refs.push(path.join(dir, refRel));
    }
    fs.writeFileSync(path.join(dir, f.path), techniqueDoc(f.tech, refRel));
  }
  const instructions = clipInstructions(c, lib);
  fs.writeFileSync(path.join(dir, 'MOTIONARY.md'), instructions);
  // Each CLI picks up its own project-instructions file.
  const pointer = 'Read MOTIONARY.md in this folder: it explains this project and what to deliver.\n';
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) fs.writeFileSync(path.join(dir, f), pointer);
  fs.writeFileSync(path.join(dir, 'BRIEF.md'), clipBrief(c, techs, styleExists(c.baseStyle)));
  return { dir, refs, photos: c.photos.map((p) => path.join(dir, 'assets', p.file)) };
}

const outFile = (clipId: string) => path.join(projectDir(clipId), 'out', 'clip.mp4');
/** out/clip.mp4 (the agent's render: picture and music) with the narration and sound effects laid on. */
const finalFile = (clipId: string) => path.join(projectDir(clipId), 'out', 'final.mp4');

async function narrate(ctx: JobContext, clipId: string) {
  ctx.stage('내레이션 녹음 중');
  const c = await ensureNarration(clipId, { log: (t) => ctx.log('info', t), signal: ctx.signal });
  if (c.narration) ctx.log('info', `클립 길이: ${c.narration.duration.toFixed(2)}초 (내레이션 기준)`);
  else ctx.log('info', '대본이 없어서 내레이션 없이 만들어요 (길이는 AI가 정해요)');
  return c;
}
const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

async function runBuild(ctx: JobContext, dir: string) {
  if (!fs.existsSync(path.join(dir, 'build.sh'))) return;
  ctx.stage('build.sh로 영상 렌더링 중');
  const r = await run('sh', ['build.sh'], {
    cwd: dir,
    env: { ...process.env, LIB: libPath() },
    signal: ctx.signal,
    onLine: (l) => ctx.log('stderr', l.slice(0, 400)),
  });
  if (r.code !== 0) ctx.log('error', `build.sh 종료 코드 ${r.code}`);
}

function readSegments(dir: string, duration: number): TimelineSegment[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'));
    const segs: TimelineSegment[] = (j.segments ?? [])
      .map((s: any) => ({
        start: Math.max(0, Number(s.start)),
        end: Math.min(duration || Infinity, Number(s.end)),
        label: String(s.label ?? ''),
        techniques: Array.isArray(s.techniques) ? s.techniques.map(String) : [],
      }))
      .filter((s: TimelineSegment) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);
    return segs;
  } catch {
    return [];
  }
}

async function saveVersion(ctx: JobContext, clipId: string, notes: TimeNote[]): Promise<ClipVersion> {
  const dir = projectDir(clipId);
  const raw = outFile(clipId);
  if (!((await probe(raw)).duration > 0)) throw new Error('out/clip.mp4를 읽을 수 없습니다');
  ctx.stage('내레이션과 효과음 입히는 중');
  const out = finalFile(clipId);
  await muxClip(db.clips.must(clipId), raw, out, { log: (t) => ctx.log('info', t), signal: ctx.signal });
  const info = await probe(out);
  const c = db.clips.must(clipId);
  const n = (c.versions[c.versions.length - 1]?.n ?? 0) + 1;
  const file = `v${pad(n)}.mp4`;
  fs.mkdirSync(versionsDir(clipId), { recursive: true });
  fs.copyFileSync(out, path.join(versionsDir(clipId), file));
  const v: ClipVersion = { n, file, duration: info.duration, createdAt: now(), jobId: ctx.job.id, notes, segments: readSegments(dir, info.duration) };
  db.clips.update(clipId, (x) => {
    x.versions.push(v);
    x.status = 'ready';
    if (notes.length) x.draftNotes = x.draftNotes.filter((d) => !notes.some((m) => m.id === d.id));
  });
  ctx.log('info', `버전 ${n} 저장 (${info.duration.toFixed(1)}초)`);
  return v;
}

async function generate(ctx: JobContext, clipId: string) {
  try {
    db.clips.update(clipId, (v) => (v.status = 'working'));
    if (!opuscarStatus().installed) throw new Error('lemo-opuscar 라이브러리가 설치되어 있지 않습니다. 설정에서 먼저 설치해 주세요.');
    await narrate(ctx, clipId);
    ctx.stage('프로젝트 준비 중');
    const { dir, refs, photos } = prepareProject(clipId);
    fs.rmSync(path.join(dir, 'out', 'clip.mp4'), { force: true });
    const c = db.clips.must(clipId);
    ctx.stage('AI가 영상을 만드는 중 (수십 분 걸릴 수 있습니다)');
    const r = await runAgentTask(ctx, {
      agentId: c.agent,
      cwd: dir,
      prompt: clipStartPrompt(),
      images: [...photos, ...refs].slice(0, 16),
      sessionKey: `clip:${clipId}`,
    });
    db.clips.update(clipId, (v) => (v.agentSessionId = r.sessionId));
    if (!fs.existsSync(outFile(clipId))) await runBuild(ctx, dir);
    if (!fs.existsSync(outFile(clipId))) throw new Error('에이전트가 out/clip.mp4를 만들지 못했습니다. 로그를 확인한 뒤 다시 시도해 주세요.');
    await saveVersion(ctx, clipId, []);
  } catch (e: any) {
    db.clips.update(clipId, (v) => {
      v.status = v.versions.length ? 'ready' : 'error';
      v.error = String(e?.message || e);
    });
    throw e;
  }
}

/** Applies revision notes to a clip inside an existing job (also used by sequence revisions). */
export async function revise(ctx: JobContext, clipId: string, notes: TimeNote[]) {
  try {
    db.clips.update(clipId, (v) => (v.status = 'working'));
    const c = db.clips.must(clipId);
    const dir = projectDir(clipId);
    const last = c.versions[c.versions.length - 1];
    const round = c.versions.length;
    const rdir = path.join(dir, 'revisions', `r${pad(round)}`);
    fs.mkdirSync(rdir, { recursive: true });
    ctx.stage('수정 지점 이미지 만드는 중');
    const stills: string[] = [];
    const current = path.join(versionsDir(clipId), last.file);
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const t = Math.min(Math.max(0, n.start), Math.max(0, last.duration - 0.05));
      const f = path.join(rdir, `note${pad(i + 1)}_${t.toFixed(2)}s.jpg`);
      try {
        await frameAt(current, t, f, 960);
        stills.push(f);
      } catch {}
    }
    const techs = writeNoteTechniques(notes, dir, rdir);
    const text = notesText(notes, techs);
    fs.writeFileSync(path.join(rdir, 'NOTES.md'), `# Revision ${round}\n\n${text}\n`);
    fs.appendFileSync(path.join(dir, 'REVISIONS.md'), `\n## Round ${round} (v${pad(last.n)} → next)\n\n${text}\n`);
    // Keep the narration and brief current in case the user edited the script or settings.
    await narrate(ctx, clipId);
    prepareProject(clipId);
    const before = mtime(outFile(clipId));
    ctx.stage('AI가 수정 사항을 반영하는 중');
    await runAgentTask(ctx, {
      agentId: c.agent,
      cwd: dir,
      prompt: clipRevisionPrompt(round, notes, path.relative(dir, rdir), techs),
      sessionKey: `clip:${clipId}`,
      resumeSessionId: c.agentSessionId,
      images: stills.slice(0, 12),
    });
    if (mtime(outFile(clipId)) === before) await runBuild(ctx, dir);
    if (mtime(outFile(clipId)) === before) throw new Error('에이전트가 영상을 다시 렌더링하지 않았습니다 (out/clip.mp4가 바뀌지 않음)');
    await saveVersion(ctx, clipId, notes);
  } catch (e: any) {
    db.clips.update(clipId, (v) => {
      v.status = v.versions.length ? 'ready' : 'error';
      v.error = String(e?.message || e);
    });
    throw e;
  }
}

/** Writes the techniques picked with "추출변경" into the revision folder, for the agent to read. */
function writeNoteTechniques(notes: TimeNote[], dir: string, rdir: string): NoteTechniques {
  const out: NoteTechniques = {};
  const tdir = path.join(rdir, 'techniques');
  let k = 0;
  for (const n of notes) {
    for (const id of n.techniqueIds ?? []) {
      const t = db.techniques.get(id);
      if (!t) continue;
      fs.mkdirSync(tdir, { recursive: true });
      const base = techniqueFiles([t])[0].path.replace(/^techniques\/\d+-/, `${String(++k).padStart(2, '0')}-`);
      let ref: string | undefined;
      const thumb = path.join(techniqueDir(t.id), 'thumb.jpg');
      if (fs.existsSync(thumb)) {
        ref = path.relative(dir, path.join(tdir, base.replace(/\.md$/, '.jpg')));
        fs.copyFileSync(thumb, path.join(dir, ref));
      }
      fs.writeFileSync(path.join(tdir, base), techniqueDoc(t, ref));
      (out[n.id] ??= []).push({ path: path.relative(dir, path.join(tdir, base)), name: t.name });
    }
  }
  return out;
}

export function deleteClip(id: string) {
  const c = db.clips.must(id);
  if (isActive(c.jobId)) throw Object.assign(new Error('작업 중인 클립은 지울 수 없습니다'), { status: 409 });
  dropSession(`clip:${id}`);
  fs.rmSync(clipDir(id), { recursive: true, force: true });
  db.clips.delete(id);
}

export function versionFile(clipId: string, n?: number | null) {
  const c = db.clips.must(clipId);
  const v = n == null ? c.versions[c.versions.length - 1] : c.versions.find((x) => x.n === n);
  if (!v) return null;
  return { v, file: path.join(versionsDir(clipId), v.file) };
}
