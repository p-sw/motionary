import fs from 'node:fs';
import path from 'node:path';
import { dirs, getSettings } from '../config.ts';
import { db, newId, now } from '../store.ts';
import { enqueue, type JobContext } from '../jobs.ts';
import { runAgentTask } from '../acp/agents.ts';
import { buildScenes, detectCuts, fixedSlices, frameAt, probe, sceneStrip, scenePreview } from '../media/ffmpeg.ts';
import { downloadYoutube, parseSrt, transcriptFor, type Downloaded } from '../media/youtube.ts';
import { analysisPrompt, rangeAnalysisPrompt } from '../prompts.ts';
import { libPath, opuscarStatus } from '../opuscar.ts';
import { parseTime, fmtTime } from '../../../shared/timeline.ts';
import { TECHNIQUE_CATEGORIES, type SourceRange, type Technique, type TechniqueCategory, type VideoSource } from '../../../shared/types.ts';

export const sourceDir = (id: string) => path.join(dirs.sources, id);
export const techniqueDir = (id: string) => path.join(dirs.techniques, id);
const pad = (i: number) => String(i).padStart(2, '0');

/** Steps shown in the UI while a video is analyzed (Job.progress.steps). */
export const ANALYZE_STEPS = ['영상 준비', '장면 나누기', '장면 이미지 만들기', 'AI 기법 분석', '라이브러리에 저장'];
/** Steps for a time-range analysis (fixed slices instead of detected scenes). */
export const RANGE_STEPS = ['영상 구간 준비', '구간 나누기', '구간 이미지 만들기', 'AI 효과 분석', '라이브러리에 저장'];
/** Limits for a time-range analysis. */
export const RANGE_LIMITS = { maxDuration: 600, minInterval: 1, maxInterval: 10, maxSlices: 60 };
/** Written next to the video when only a section of it was downloaded: {start, end} in seconds of the original. */
const SECTION_FILE = 'section.json';

const badRange = (m: string) => Object.assign(new Error(m), { status: 400 });
const toSec = (v: unknown) => (typeof v === 'number' ? v : parseTime(String(v ?? '')));

/**
 * Reads the user's range: start as "2:59" or seconds, duration as "30" or
 * "0:30", interval in seconds. Throws a 400 error with a Korean message.
 */
export function parseRange(raw: { start?: unknown; duration?: unknown; interval?: unknown }): SourceRange {
  const start = toSec(raw.start);
  const duration = toSec(raw.duration);
  const interval = raw.interval === undefined || raw.interval === '' ? 2 : toSec(raw.interval);
  if (!Number.isFinite(start) || start < 0) throw badRange('시작 시간을 mm:ss 형식으로 적어 주세요 (예: 2:59)');
  if (!Number.isFinite(duration) || duration <= 0) throw badRange('길이를 초나 mm:ss로 적어 주세요 (예: 30)');
  if (duration > RANGE_LIMITS.maxDuration) throw badRange(`길이는 ${RANGE_LIMITS.maxDuration / 60}분까지 넣을 수 있어요`);
  if (!Number.isFinite(interval) || interval < RANGE_LIMITS.minInterval || interval > RANGE_LIMITS.maxInterval)
    throw badRange(`간격은 ${RANGE_LIMITS.minInterval}~${RANGE_LIMITS.maxInterval}초 사이로 정해 주세요`);
  if (Math.ceil(duration / interval - 1e-9) > RANGE_LIMITS.maxSlices)
    throw badRange(`구간이 너무 많아요 (최대 ${RANGE_LIMITS.maxSlices}개). 길이를 줄이거나 간격을 늘려 주세요`);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { start: r3(start), duration: r3(duration), interval: r3(interval) };
}

export const rangeLabel = (r: SourceRange) => `${fmtTime(r.start, false)}~${fmtTime(r.start + r.duration, false)}`;

/** The agent appends a scene index here after it finishes each scene. */
export const PROGRESS_FILE = 'progress.txt';

/** Scene indices listed in progress.txt that are in range, in the order written. */
export function readSceneProgress(text: string, total: number): number[] {
  const seen = new Set<number>();
  for (const m of text.matchAll(/\d+/g)) {
    const n = Number(m[0]);
    if (n >= 0 && n < total) seen.add(n);
  }
  return [...seen];
}

/** Picks a scene number out of a tool-call title such as "Read frames/scene_03.jpg". */
export function sceneFromToolTitle(title: string): number | null {
  const m = title.match(/scene_(\d+)\.(?:jpg|mp4)/);
  return m ? Number(m[1]) : null;
}

export function startAnalysis(o: { url?: string; uploadPath?: string; uploadName?: string; agentId?: string; range?: SourceRange }): VideoSource {
  const s = getSettings();
  const base = o.uploadName || o.url || '영상';
  const src: VideoSource = {
    id: newId('s'),
    url: o.url,
    title: o.range ? `${base} (${rangeLabel(o.range)})` : base,
    range: o.range,
    duration: 0,
    status: 'queued',
    agent: o.agentId || s.defaultAgent,
    scenes: [],
    techniqueIds: [],
    createdAt: now(),
  };
  const dir = sourceDir(src.id);
  fs.mkdirSync(dir, { recursive: true });
  if (o.uploadPath) {
    const ext = path.extname(o.uploadName || o.uploadPath) || '.mp4';
    fs.renameSync(o.uploadPath, path.join(dir, 'source' + ext));
  }
  db.sources.put(src);
  const job = enqueue('analyze', `영상 분석: ${src.title}`, src.id, (ctx) => analyze(ctx, src.id));
  db.sources.update(src.id, (v) => (v.jobId = job.id));
  return db.sources.must(src.id);
}

export function retryAnalysis(id: string) {
  const src = db.sources.must(id);
  const job = enqueue('analyze', `영상 분석: ${src.title}`, src.id, (ctx) => analyze(ctx, src.id));
  db.sources.update(id, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
  });
}

function setStatus(id: string, status: VideoSource['status'], patch: Partial<VideoSource> = {}) {
  db.sources.update(id, (v) => Object.assign(v, { status }, patch));
}

async function analyze(ctx: JobContext, id: string) {
  const s = getSettings();
  const dir = sourceDir(id);
  const src = db.sources.must(id);
  const range = src.range;
  const steps = range ? RANGE_STEPS : ANALYZE_STEPS;
  const noun = range ? '구간' : '장면';
  try {
    // 1. The video
    let video = fs.readdirSync(dir).find((f) => /^source\.(mp4|mkv|webm|mov|m4v)$/i.test(f));
    let subtitles: string | null = null;
    let description = '';
    if (!video && src.url) {
      setStatus(id, 'downloading');
      ctx.progress({ steps, step: 0, detail: range ? `${rangeLabel(range)} 구간만 내려받는 중` : '유튜브에서 내려받는 중' });
      ctx.stage(range ? `유튜브 영상 ${rangeLabel(range)} 구간 내려받는 중` : '유튜브 영상 내려받는 중');
      const onProgress = (p: { percent: number; part: number; size?: string; speed?: string; eta?: string }) =>
        ctx.progress({
          percent: p.percent,
          detail: [p.part > 1 ? `파일 ${p.part}` : '', p.size, p.speed, p.eta ? `남은 시간 ${p.eta}` : ''].filter(Boolean).join(' · '),
        });
      const log = (l: string) => ctx.log('stderr', l.slice(0, 300));
      let d: Downloaded;
      if (range) {
        const section = { start: range.start, end: range.start + range.duration };
        try {
          d = await downloadYoutube(src.url, dir, log, ctx.signal, onProgress, section);
          fs.writeFileSync(path.join(dir, SECTION_FILE), JSON.stringify(section));
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          ctx.log('error', `구간만 내려받지 못해서 영상 전체를 내려받습니다: ${String((e as any)?.message || e).slice(0, 300)}`);
          for (const f of fs.readdirSync(dir)) if (f.startsWith('source.')) fs.rmSync(path.join(dir, f), { force: true });
          ctx.progress({ percent: 0, detail: '영상 전체 내려받는 중' });
          d = await downloadYoutube(src.url, dir, log, ctx.signal, onProgress);
        }
      } else d = await downloadYoutube(src.url, dir, log, ctx.signal, onProgress);
      video = path.basename(d.video);
      subtitles = d.subtitles;
      description = d.description;
      setStatus(id, 'downloading', { title: range ? `${d.title} (${rangeLabel(range)})` : d.title });
    } else {
      ctx.progress({ steps, step: 0, detail: '올린 파일 사용' });
      subtitles = fs.readdirSync(dir).find((f) => f.endsWith('.srt')) ?? null;
      if (subtitles) subtitles = path.join(dir, subtitles);
    }
    if (!video) throw new Error('분석할 영상이 없습니다');
    const file = path.join(dir, video);
    const info = await probe(file);
    ctx.log('info', `길이 ${info.duration.toFixed(1)}초, ${info.width}×${info.height}`);
    // Scene times are in the original video; `offset` is where this file starts in it.
    const offset = range ? readSection(dir)?.start ?? 0 : 0;
    const fileT = (t: number) => Math.max(0, t - offset);

    // 2. Scenes (or fixed slices of the chosen range)
    let ranges: { start: number; end: number }[];
    if (range) {
      setStatus(id, 'detecting', { duration: range.duration });
      ctx.progress({ step: 1, detail: `${range.interval}초 간격으로 나누는 중` });
      ctx.stage('구간 나누는 중');
      const fileEnd = offset + info.duration;
      if (range.start >= fileEnd - 0.2) throw new Error(`시작 시간 ${fmtTime(range.start, false)}이 영상 길이(${fmtTime(fileEnd, false)})보다 뒤에 있어요`);
      const end = Math.min(range.start + range.duration, fileEnd);
      if (end < range.start + range.duration - 0.5) ctx.log('info', `영상이 ${fmtTime(fileEnd, false)}에 끝나서 ${fmtTime(end, false)}까지만 봅니다`);
      ranges = fixedSlices(range.start, end, range.interval);
    } else {
      setStatus(id, 'detecting', { duration: info.duration });
      ctx.progress({ step: 1, percent: 0, detail: `0초 / ${Math.round(info.duration)}초` });
      ctx.stage('장면 나누는 중');
      const cuts = await detectCuts(file, s.sceneThreshold, ctx.signal, (t) =>
        ctx.progress({
          percent: info.duration > 0 ? Math.min(100, (t / info.duration) * 100) : undefined,
          detail: `${Math.round(Math.min(t, info.duration))}초 / ${Math.round(info.duration)}초`,
        }),
      );
      ranges = buildScenes(cuts, info.duration, 1.2, s.maxScenes);
    }
    const cues = subtitles ? parseSrt(fs.readFileSync(subtitles, 'utf8')) : [];
    ctx.log('info', `${noun} ${ranges.length}개${cues.length ? `, 자막 ${cues.length}줄` : ', 자막 없음'}`);
    fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'previews'), { recursive: true });
    const scenes = [];
    ctx.progress({ step: 2, current: 0, total: ranges.length });
    for (let i = 0; i < ranges.length; i++) {
      ctx.check();
      ctx.progress({ current: i, total: ranges.length, detail: `${noun} ${i + 1} 만드는 중` });
      ctx.stage(`${noun} 이미지 만드는 중 (${i + 1}/${ranges.length})`);
      const r = ranges[i];
      const a = fileT(r.start);
      const b = fileT(r.end);
      await sceneStrip(file, a, b, path.join(dir, 'frames', `scene_${pad(i)}.jpg`), ctx.signal);
      await frameAt(file, (a + b) / 2, path.join(dir, 'frames', `thumb_${pad(i)}.jpg`));
      await scenePreview(file, a, b, path.join(dir, 'previews', `scene_${pad(i)}.mp4`), ctx.signal);
      scenes.push({ index: i, start: r.start, end: r.end, transcript: transcriptFor(cues, r.start, r.end) });
    }
    fs.writeFileSync(
      path.join(dir, 'scenes.json'),
      JSON.stringify(
        scenes.map((sc) => ({ ...sc, strip: `frames/scene_${pad(sc.index)}.jpg` })),
        null,
        2,
      ),
    );
    if (range && ranges.length) {
      // The whole range, for the shared-style technique's card.
      const a = fileT(ranges[0].start);
      const b = fileT(ranges[ranges.length - 1].end);
      await frameAt(file, (a + b) / 2, path.join(dir, 'frames', 'thumb_common.jpg'));
      await scenePreview(file, a, b, path.join(dir, 'previews', 'common.mp4'), ctx.signal);
    }
    setStatus(id, 'analyzing', { scenes });

    // 3. The agent turns scenes into technique skills
    ctx.progress({ step: 3, current: 0, total: scenes.length, detail: 'AI 에이전트 연결 중' });
    ctx.stage(range ? 'AI가 구간별 효과를 분석하는 중' : 'AI가 장면별 기법을 분석하는 중');
    const out = path.join(dir, 'techniques.json');
    fs.rmSync(out, { force: true });
    const cur = db.sources.must(id);
    const lib = opuscarStatus().installed ? libPath() : null;
    const stopWatch = watchSceneProgress(ctx, dir, scenes.length, noun);
    const result = await runAgentTask(stopWatch.ctx, {
      agentId: cur.agent,
      cwd: dir,
      prompt: range
        ? rangeAnalysisPrompt({
            language: s.language,
            title: cur.title,
            url: cur.url,
            description,
            start: scenes[0]?.start ?? range.start,
            end: scenes[scenes.length - 1]?.end ?? range.start + range.duration,
            interval: range.interval,
            sliceCount: scenes.length,
            lib,
          })
        : analysisPrompt({ language: s.language, title: cur.title, url: cur.url, description, sceneCount: scenes.length, lib }),
      images: scenes.slice(0, range ? RANGE_LIMITS.maxSlices : 24).map((sc) => path.join(dir, 'frames', `scene_${pad(sc.index)}.jpg`)),
    }).finally(stopWatch.stop);
    let parsed: any = null;
    if (fs.existsSync(out)) parsed = tryJson(fs.readFileSync(out, 'utf8'));
    if (!parsed) parsed = tryJson(result.text);
    if (range && parsed) parsed = rangeToScenes(parsed);
    if (!parsed?.scenes) throw new Error('에이전트가 techniques.json을 만들지 않았습니다');

    // 4. Save techniques to the library
    ctx.progress({ step: 4, detail: '기법을 라이브러리에 저장하는 중' });
    ctx.stage('라이브러리에 저장하는 중');
    let commonId: string | undefined;
    if (range && parsed.common) commonId = importCommon(id, parsed.common);
    const ids = importTechniques(id, parsed, range ? 'segment' : undefined);
    setStatus(id, 'done', {
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      techniqueIds: [...db.sources.must(id).techniqueIds, ...(commonId ? [commonId] : []), ...ids],
      commonTechniqueId: commonId ?? db.sources.must(id).commonTechniqueId,
      scenes: scenes.map((sc) => ({ ...sc, description: parsed.scenes.find((p: any) => Number(p.index) === sc.index)?.description })),
    });
    ctx.log('info', `기법 ${ids.length}개를 라이브러리에 추가했습니다`);
  } catch (e: any) {
    setStatus(id, 'error', { error: String(e?.message || e) });
    throw e;
  }
}

/**
 * Follows the agent through the scenes: polls progress.txt (scenes it has
 * finished) and watches its tool calls for the scene image it is looking at.
 * Returns a ctx to hand to the agent whose log() also feeds the progress.
 */
function watchSceneProgress(ctx: JobContext, dir: string, total: number, noun = '장면') {
  const file = path.join(dir, PROGRESS_FILE);
  fs.rmSync(file, { force: true });
  let done: number[] = [];
  let looking: number | null = null;
  let connected = false;
  const update = () => {
    const parts: string[] = [];
    if (looking != null && !done.includes(looking)) parts.push(`${noun} ${looking + 1} 보는 중`);
    else if (done.length) parts.push(`${noun} ${done[done.length - 1] + 1} 정리 완료`);
    else parts.push(connected ? `${noun} 살펴보는 중` : 'AI 에이전트 연결 중');
    ctx.progress({ current: done.length, total, detail: parts.join(' · ') });
  };
  const poll = () => {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    const next = readSceneProgress(text, total);
    if (next.length !== done.length) {
      done = next;
      update();
    }
  };
  const timer = setInterval(poll, 1000);
  const agentCtx: JobContext = {
    ...ctx,
    log(kind, text, key) {
      ctx.log(kind, text, key);
      if (!connected && (kind === 'tool' || kind === 'message' || kind === 'thought')) {
        connected = true;
        update();
      }
      if (kind === 'tool') {
        const n = sceneFromToolTitle(text);
        if (n != null && n < total && n !== looking) {
          looking = n;
          update();
        }
      }
    },
  };
  return {
    ctx: agentCtx,
    stop: () => {
      clearInterval(timer);
      poll();
    },
  };
}

/** Accepts a JSON document, or the first {...} block inside text. */
export function tryJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {}
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    try {
      return JSON.parse(fence[1]);
    } catch {}
  }
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      return JSON.parse(text.slice(a, b + 1));
    } catch {}
  }
  return null;
}

export function normCategory(c: unknown): TechniqueCategory {
  const v = String(c ?? '').toLowerCase().trim();
  return (TECHNIQUE_CATEGORIES as readonly string[]).includes(v) ? (v as TechniqueCategory) : 'other';
}

function readSection(dir: string): { start: number; end: number } | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, SECTION_FILE), 'utf8'));
    return Number.isFinite(j.start) ? j : null;
  } catch {
    return null;
  }
}

/**
 * Turns a range answer ({common, segments: [{index, description, technique}]})
 * into the scene shape importTechniques reads, keeping `common` aside.
 * Also accepts the plain scene shape, in case the agent used it.
 */
export function rangeToScenes(parsed: any): any {
  if (!parsed || typeof parsed !== 'object') return parsed;
  if (!Array.isArray(parsed.segments)) return parsed;
  return {
    ...parsed,
    scenes: parsed.segments.map((sg: any) => ({
      index: sg?.index,
      description: sg?.description,
      techniques: sg?.technique ? [sg.technique] : Array.isArray(sg?.techniques) ? sg.techniques : [],
    })),
  };
}

function techniqueFrom(t: any, sourceId: string, source: Technique['source'], files: { thumb: string; preview: string }, role?: Technique['role']): Technique | null {
  if (!t?.name || !t?.skill) return null;
  const id = newId('t');
  const tdir = techniqueDir(id);
  fs.mkdirSync(tdir, { recursive: true });
  const hasThumb = fs.existsSync(files.thumb);
  const hasPreview = fs.existsSync(files.preview);
  if (hasThumb) fs.copyFileSync(files.thumb, path.join(tdir, 'thumb.jpg'));
  if (hasPreview) fs.copyFileSync(files.preview, path.join(tdir, 'preview.mp4'));
  return {
    id,
    name: String(t.name).slice(0, 120),
    category: normCategory(t.category),
    summary: String(t.summary ?? '').slice(0, 1000),
    tags: Array.isArray(t.tags) ? t.tags.map(String).slice(0, 10) : [],
    skill: String(t.skill),
    opuscarStyle: typeof t.opuscarStyle === 'string' && t.opuscarStyle ? t.opuscarStyle : null,
    source,
    hasThumb,
    hasPreview,
    ...(role ? { role } : {}),
    createdAt: now(),
    updatedAt: now(),
  };
}

/** Saves a range's shared-style technique; returns its id. */
export function importCommon(sourceId: string, t: any): string | undefined {
  const src = db.sources.must(sourceId);
  const dir = sourceDir(sourceId);
  const first = src.scenes[0];
  const last = src.scenes[src.scenes.length - 1];
  const start = first?.start ?? src.range?.start ?? 0;
  const end = last?.end ?? (src.range ? src.range.start + src.range.duration : 0);
  const tech = techniqueFrom(
    t,
    sourceId,
    { sourceId, url: src.url, title: src.title, sceneIndex: -1, start, end },
    { thumb: path.join(dir, 'frames', 'thumb_common.jpg'), preview: path.join(dir, 'previews', 'common.mp4') },
    'common',
  );
  if (!tech) return undefined;
  db.techniques.put(tech);
  return tech.id;
}

export function importTechniques(sourceId: string, parsed: any, role?: Technique['role']): string[] {
  const src = db.sources.must(sourceId);
  const dir = sourceDir(sourceId);
  const ids: string[] = [];
  for (const sc of parsed.scenes ?? []) {
    const idx = Number(sc.index);
    const scene = src.scenes.find((x) => x.index === idx);
    for (const t of sc.techniques ?? []) {
      const tech = techniqueFrom(
        t,
        sourceId,
        { sourceId, url: src.url, title: src.title, sceneIndex: idx, start: scene?.start ?? 0, end: scene?.end ?? 0 },
        { thumb: path.join(dir, 'frames', `thumb_${pad(idx)}.jpg`), preview: path.join(dir, 'previews', `scene_${pad(idx)}.mp4`) },
        role,
      );
      if (!tech) continue;
      db.techniques.put(tech);
      ids.push(tech.id);
    }
  }
  return ids;
}
