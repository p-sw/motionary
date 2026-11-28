import fs from 'node:fs';
import path from 'node:path';
import { dirs, getSettings } from '../config.ts';
import { db, newId, now } from '../store.ts';
import { enqueue, type JobContext } from '../jobs.ts';
import { runAgentTask } from '../acp/agents.ts';
import { buildScenes, detectCuts, frameAt, probe, sceneStrip, scenePreview } from '../media/ffmpeg.ts';
import { downloadYoutube, parseSrt, transcriptFor } from '../media/youtube.ts';
import { analysisPrompt } from '../prompts.ts';
import { libPath, opuscarStatus } from '../opuscar.ts';
import { TECHNIQUE_CATEGORIES, type Technique, type TechniqueCategory, type VideoSource } from '../../../shared/types.ts';

export const sourceDir = (id: string) => path.join(dirs.sources, id);
export const techniqueDir = (id: string) => path.join(dirs.techniques, id);
const pad = (i: number) => String(i).padStart(2, '0');

/** Steps shown in the UI while a video is analyzed (Job.progress.steps). */
export const ANALYZE_STEPS = ['영상 준비', '장면 나누기', '장면 이미지 만들기', 'AI 기법 분석', '라이브러리에 저장'];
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

export function startAnalysis(o: { url?: string; uploadPath?: string; uploadName?: string; agentId?: string }): VideoSource {
  const s = getSettings();
  const src: VideoSource = {
    id: newId('s'),
    url: o.url,
    title: o.uploadName || o.url || '영상',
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
  try {
    // 1. The video
    let video = fs.readdirSync(dir).find((f) => /^source\.(mp4|mkv|webm|mov|m4v)$/i.test(f));
    let subtitles: string | null = null;
    let description = '';
    if (!video && src.url) {
      setStatus(id, 'downloading');
      ctx.progress({ steps: ANALYZE_STEPS, step: 0, detail: '유튜브에서 내려받는 중' });
      ctx.stage('유튜브 영상 내려받는 중');
      const d = await downloadYoutube(
        src.url,
        dir,
        (l) => ctx.log('stderr', l.slice(0, 300)),
        ctx.signal,
        (p) =>
          ctx.progress({
            percent: p.percent,
            detail: [p.part > 1 ? `파일 ${p.part}` : '', p.size, p.speed, p.eta ? `남은 시간 ${p.eta}` : ''].filter(Boolean).join(' · '),
          }),
      );
      video = path.basename(d.video);
      subtitles = d.subtitles;
      description = d.description;
      setStatus(id, 'downloading', { title: d.title });
    } else {
      ctx.progress({ steps: ANALYZE_STEPS, step: 0, detail: '올린 파일 사용' });
      subtitles = fs.readdirSync(dir).find((f) => f.endsWith('.srt')) ?? null;
      if (subtitles) subtitles = path.join(dir, subtitles);
    }
    if (!video) throw new Error('분석할 영상이 없습니다');
    const file = path.join(dir, video);
    const info = await probe(file);
    ctx.log('info', `길이 ${info.duration.toFixed(1)}초, ${info.width}×${info.height}`);

    // 2. Scenes
    setStatus(id, 'detecting', { duration: info.duration });
    ctx.progress({ step: 1, percent: 0, detail: `0초 / ${Math.round(info.duration)}초` });
    ctx.stage('장면 나누는 중');
    const cuts = await detectCuts(file, s.sceneThreshold, ctx.signal, (t) =>
      ctx.progress({
        percent: info.duration > 0 ? Math.min(100, (t / info.duration) * 100) : undefined,
        detail: `${Math.round(Math.min(t, info.duration))}초 / ${Math.round(info.duration)}초`,
      }),
    );
    const ranges = buildScenes(cuts, info.duration, 1.2, s.maxScenes);
    const cues = subtitles ? parseSrt(fs.readFileSync(subtitles, 'utf8')) : [];
    ctx.log('info', `장면 ${ranges.length}개${cues.length ? `, 자막 ${cues.length}줄` : ', 자막 없음'}`);
    fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'previews'), { recursive: true });
    const scenes = [];
    ctx.progress({ step: 2, current: 0, total: ranges.length });
    for (let i = 0; i < ranges.length; i++) {
      ctx.check();
      ctx.progress({ current: i, total: ranges.length, detail: `장면 ${i + 1} 만드는 중` });
      ctx.stage(`장면 이미지 만드는 중 (${i + 1}/${ranges.length})`);
      const r = ranges[i];
      await sceneStrip(file, r.start, r.end, path.join(dir, 'frames', `scene_${pad(i)}.jpg`), ctx.signal);
      await frameAt(file, (r.start + r.end) / 2, path.join(dir, 'frames', `thumb_${pad(i)}.jpg`));
      await scenePreview(file, r.start, r.end, path.join(dir, 'previews', `scene_${pad(i)}.mp4`), ctx.signal);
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
    setStatus(id, 'analyzing', { scenes });

    // 3. The agent turns scenes into technique skills
    ctx.progress({ step: 3, current: 0, total: scenes.length, detail: 'AI 에이전트 연결 중' });
    ctx.stage('AI가 장면별 기법을 분석하는 중');
    const out = path.join(dir, 'techniques.json');
    fs.rmSync(out, { force: true });
    const cur = db.sources.must(id);
    const stopWatch = watchSceneProgress(ctx, dir, scenes.length);
    const result = await runAgentTask(stopWatch.ctx, {
      agentId: cur.agent,
      cwd: dir,
      prompt: analysisPrompt({
        language: s.language,
        title: cur.title,
        url: cur.url,
        description,
        sceneCount: scenes.length,
        lib: opuscarStatus().installed ? libPath() : null,
      }),
      images: scenes.slice(0, 24).map((sc) => path.join(dir, 'frames', `scene_${pad(sc.index)}.jpg`)),
    }).finally(stopWatch.stop);
    let parsed: any = null;
    if (fs.existsSync(out)) parsed = tryJson(fs.readFileSync(out, 'utf8'));
    if (!parsed) parsed = tryJson(result.text);
    if (!parsed?.scenes) throw new Error('에이전트가 techniques.json을 만들지 않았습니다');

    // 4. Save techniques to the library
    ctx.progress({ step: 4, detail: '기법을 라이브러리에 저장하는 중' });
    ctx.stage('라이브러리에 저장하는 중');
    const ids = importTechniques(id, parsed);
    setStatus(id, 'done', {
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      techniqueIds: [...db.sources.must(id).techniqueIds, ...ids],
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
function watchSceneProgress(ctx: JobContext, dir: string, total: number) {
  const file = path.join(dir, PROGRESS_FILE);
  fs.rmSync(file, { force: true });
  let done: number[] = [];
  let looking: number | null = null;
  let connected = false;
  const update = () => {
    const parts: string[] = [];
    if (looking != null && !done.includes(looking)) parts.push(`장면 ${looking + 1} 보는 중`);
    else if (done.length) parts.push(`장면 ${done[done.length - 1] + 1} 정리 완료`);
    else parts.push(connected ? '장면 살펴보는 중' : 'AI 에이전트 연결 중');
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

export function importTechniques(sourceId: string, parsed: any): string[] {
  const src = db.sources.must(sourceId);
  const dir = sourceDir(sourceId);
  const ids: string[] = [];
  for (const sc of parsed.scenes ?? []) {
    const idx = Number(sc.index);
    const scene = src.scenes.find((x) => x.index === idx);
    for (const t of sc.techniques ?? []) {
      if (!t?.name || !t?.skill) continue;
      const id = newId('t');
      const tdir = techniqueDir(id);
      fs.mkdirSync(tdir, { recursive: true });
      const thumb = path.join(dir, 'frames', `thumb_${pad(idx)}.jpg`);
      const prev = path.join(dir, 'previews', `scene_${pad(idx)}.mp4`);
      const hasThumb = fs.existsSync(thumb);
      const hasPreview = fs.existsSync(prev);
      if (hasThumb) fs.copyFileSync(thumb, path.join(tdir, 'thumb.jpg'));
      if (hasPreview) fs.copyFileSync(prev, path.join(tdir, 'preview.mp4'));
      const tech: Technique = {
        id,
        name: String(t.name).slice(0, 120),
        category: normCategory(t.category),
        summary: String(t.summary ?? '').slice(0, 1000),
        tags: Array.isArray(t.tags) ? t.tags.map(String).slice(0, 10) : [],
        skill: String(t.skill),
        opuscarStyle: typeof t.opuscarStyle === 'string' && t.opuscarStyle ? t.opuscarStyle : null,
        source: scene ? { sourceId, url: src.url, title: src.title, sceneIndex: idx, start: scene.start, end: scene.end } : { sourceId, url: src.url, title: src.title, sceneIndex: idx, start: 0, end: 0 },
        hasThumb,
        hasPreview,
        createdAt: now(),
        updatedAt: now(),
      };
      db.techniques.put(tech);
      ids.push(id);
    }
  }
  return ids;
}
