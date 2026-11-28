import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { dirs, getSettings, isMaskedSecret, publicSettings, saveSettings } from './config.ts';
import { db, newId, now } from './store.ts';
import { sseStream } from './events.ts';
import { cancelJob, enqueue, isActive, readLog } from './jobs.ts';
import { getModelLists, testAgent } from './acp/agents.ts';
import { frameAt, toolVersion } from './media/ffmpeg.ts';
import { isYoutubeUrl } from './media/youtube.ts';
import { listStyles, opuscarStatus, setupOpuscar } from './opuscar.ts';
import { normCategory, parseRange, retryAnalysis, sourceDir, startAnalysis, techniqueDir } from './pipelines/analyze.ts';
import { demoFile, startDemo } from './pipelines/demo.ts';
import { addPhoto, addSfxFile, createClip, deleteClip, generateClip, projectDir, remixClip, removePhoto, removeSfxFile, reviseClip, setSegments, versionFile } from './pipelines/clip.ts';
import { cleanCues, ensureNarration, mixFile, sfxUploadDir, voiceFile } from './pipelines/narration.ts';
import { builtinSfx } from './media/sfx.ts';
import { elevenVoices, findEdgeTts, sayVoices } from './media/tts.ts';
import { EDGE_KO_VOICES } from '../../shared/narration.ts';
import { createSequence, deleteSequence, previewLayout, renderSequence, reviseSequence, sanitizeEdit, sequenceVersionFile } from './pipelines/sequence.ts';
import type { Settings, Technique, TimeNote, TtsEngine, TtsSettings } from '../../shared/types.ts';

const upload = multer({ dest: dirs.uploads, limits: { fileSize: 4 * 1024 * 1024 * 1024 } });

type H = (req: Request, res: Response) => unknown;
const wrap = (fn: H) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const p = (req: Request, k: string) => String(req.params[k]);

/** Multer hands over non-ASCII file names as Latin-1; read them back as UTF-8 (e.g. Korean names). */
function fileName(name: string) {
  const u = Buffer.from(name, 'latin1').toString('utf8');
  return /[^\x00-\xff]/.test(name) || u.includes('\ufffd') ? name : u;
}

function cleanNotes(notes: any): TimeNote[] {
  if (!Array.isArray(notes)) return [];
  return notes
    .map((n) => ({
      id: String(n?.id || newId('n')),
      start: Math.max(0, Number(n?.start) || 0),
      end: n?.end == null || n.end === '' ? null : Math.max(0, Number(n.end)),
      text: String(n?.text ?? '').slice(0, 4000),
      scope: n?.scope === 'sequence' ? ('sequence' as const) : ('clip' as const),
      ...(typeof n?.label === 'string' && n.label.trim() ? { label: n.label.trim().slice(0, 200) } : {}),
      ...(Array.isArray(n?.techniqueIds) && n.techniqueIds.length ? { techniqueIds: n.techniqueIds.map(String).filter((id: string) => db.techniques.get(id)).slice(0, 20) } : {}),
    }))
    .filter((n) => Number.isFinite(n.start));
}

export function apiRouter() {
  const r = express.Router();
  r.use(express.json({ limit: '5mb' }));

  // ---- system ----
  r.get('/health', (_q, s) => s.json({ ok: true }));
  r.get('/events', (_q, s) => sseStream(s));

  r.get('/settings', (_q, s) => s.json(publicSettings()));
  r.put(
    '/settings',
    wrap((q, s) => {
      const b = q.body as Partial<Settings>;
      const patch: Partial<Settings> = {};
      for (const k of ['defaultAgent', 'opuscarPath', 'ytDlpPath', 'ffmpegPath', 'ffprobePath', 'language'] as const) if (typeof b[k] === 'string') (patch as any)[k] = b[k];
      for (const k of ['maxConcurrentJobs', 'maxScenes', 'sceneThreshold'] as const) if (b[k] != null && Number.isFinite(Number(b[k]))) (patch as any)[k] = Number(b[k]);
      if (Array.isArray(b.agents))
        patch.agents = b.agents
          .filter((a) => a && a.id && a.command)
          .map((a) => ({
            id: String(a.id),
            label: String(a.label || a.id),
            command: String(a.command),
            args: Array.isArray(a.args) ? a.args.map(String) : [],
            env: a.env && typeof a.env === 'object' ? a.env : undefined,
            preferredModes: Array.isArray(a.preferredModes) ? a.preferredModes.map(String) : [],
            model: typeof a.model === 'string' && a.model.trim() ? a.model.trim() : undefined,
            enabled: a.enabled !== false,
          }));
      if (b.tts && typeof b.tts === 'object') {
        const t = b.tts as Partial<TtsSettings>;
        const tp: Partial<TtsSettings> = {};
        if (['auto', 'edge', 'say', 'elevenlabs'].includes(String(t.engine))) tp.engine = t.engine as TtsEngine;
        for (const k of ['edgeVoice', 'edgeCommand', 'sayVoice', 'elevenlabsVoiceId', 'elevenlabsModel'] as const) if (typeof t[k] === 'string') tp[k] = t[k].trim();
        if (typeof t.elevenlabsApiKey === 'string' && !isMaskedSecret(t.elevenlabsApiKey)) tp.elevenlabsApiKey = t.elevenlabsApiKey.trim();
        const num = (v: unknown, lo: number, hi: number) => (v != null && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : undefined);
        const rate = num(t.rate, 0.5, 2);
        const gap = num(t.gap, 0, 5);
        const sceneGap = num(t.sceneGap, 0, 5);
        if (rate != null) tp.rate = rate;
        if (gap != null) tp.gap = gap;
        if (sceneGap != null) tp.sceneGap = sceneGap;
        patch.tts = { ...getSettings().tts, ...tp };
      }
      saveSettings(patch);
      s.json(publicSettings());
    }),
  );

  r.get(
    '/status',
    wrap(async (_q, s) => {
      const st = getSettings();
      const [ffmpeg, ffprobe, ytdlp, git, python] = await Promise.all([
        toolVersion(st.ffmpegPath),
        toolVersion(st.ffprobePath),
        toolVersion(st.ytDlpPath, ['--version']),
        toolVersion('git', ['--version']),
        toolVersion(process.platform === 'win32' ? 'python' : 'python3', ['--version']),
      ]);
      const agents = await Promise.all(
        st.agents.map(async (a) => ({ id: a.id, found: a.command === 'npx' || process.env.MOTIONARY_MOCK_AGENT ? true : !!(await toolVersion(a.command, ['--version'])) })),
      );
      const ffMajor = Number(ffmpeg?.match(/version\s+n?(\d+)/)?.[1] ?? 0);
      const edge = await findEdgeTts();
      const tts = { edge: edge ? edge.join(' ') : null, say: process.platform === 'darwin', elevenlabs: !!st.tts.elevenlabsApiKey };
      s.json({ node: process.version, ffmpeg, ffmpegOk: ffMajor >= 7, ffprobe, ytdlp, git, python, opuscar: opuscarStatus(), agents, tts });
    }),
  );

  r.get('/agents/models', (_q, s) => s.json(getModelLists()));
  r.post(
    '/agents/:id/test',
    wrap((q, s) => {
      const id = p(q, 'id');
      s.json(enqueue('agent.test', `에이전트 연결 확인: ${id}`, id, (ctx) => testAgent(ctx, id, !!q.body?.prompt)));
    }),
  );
  r.post(
    '/opuscar/setup',
    wrap((q, s) => {
      const tiers = (Array.isArray(q.body?.tiers) ? q.body.tiers : []).filter((t: string) => ['voice', 'music'].includes(t));
      s.json(enqueue('opuscar.setup', 'lemo-opuscar 설치', undefined, (ctx) => setupOpuscar(ctx, tiers)));
    }),
  );
  r.get('/opuscar/styles', (_q, s) => s.json(listStyles()));

  // ---- narration voices and sound effects ----
  r.get(
    '/tts/voices',
    wrap(async (_q, s) => {
      let elevenlabs: { id: string; label: string }[] = [];
      let elevenlabsError: string | undefined;
      try {
        elevenlabs = await elevenVoices();
      } catch (e: any) {
        elevenlabsError = String(e?.message || e);
      }
      s.json({ edge: EDGE_KO_VOICES, say: await sayVoices(), elevenlabs, elevenlabsError });
    }),
  );
  r.get(
    '/sfx/builtin/:id',
    wrap(async (q, s) => s.sendFile(await builtinSfx(p(q, 'id')))),
  );

  // ---- jobs ----
  r.get('/jobs', (_q, s) =>
    s.json(
      db.jobs
        .all()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 100),
    ),
  );
  r.get('/jobs/:id', wrap((q, s) => s.json(db.jobs.must(p(q, 'id')))));
  r.get('/jobs/:id/log', (q, s) => s.json(readLog(p(q, 'id'))));
  r.get('/jobs/:id/stream', (q, s) => {
    const id = p(q, 'id');
    const job = db.jobs.get(id);
    sseStream(s, (ev) => (ev.type === 'log' && ev.jobId === id) || (ev.type === 'job' && ev.job.id === id), [
      ...(job ? [{ type: 'job' as const, job }] : []),
      ...readLog(id).map((entry) => ({ type: 'log' as const, jobId: id, entry })),
    ]);
  });
  r.post('/jobs/:id/cancel', (q, s) => s.json({ ok: cancelJob(p(q, 'id')) }));

  // ---- library: sources (analyzed videos) ----
  r.get('/sources', (_q, s) => s.json(db.sources.all().sort((a, b) => b.createdAt.localeCompare(a.createdAt))));
  r.get('/sources/:id', wrap((q, s) => s.json(db.sources.must(p(q, 'id')))));
  r.post(
    '/sources',
    upload.single('file'),
    wrap((q, s) => {
      const url = str(q.body?.url).trim();
      const agentId = str(q.body?.agent) || undefined;
      const b = q.body ?? {};
      // Optional time range: only that part is analysed, in fixed slices.
      const range = str(b.rangeStart).trim() || str(b.rangeDuration).trim() ? parseRange({ start: b.rangeStart, duration: b.rangeDuration, interval: b.rangeInterval }) : undefined;
      if (q.file) return s.json(startAnalysis({ uploadPath: q.file.path, uploadName: fileName(q.file.originalname), agentId, range }));
      if (!url) throw bad('유튜브 링크나 영상 파일을 주세요');
      if (!isYoutubeUrl(url) && !/^https?:\/\//.test(url)) throw bad('올바른 링크가 아닙니다');
      s.json(startAnalysis({ url, agentId, range }));
    }),
  );
  r.post(
    '/sources/:id/retry',
    wrap((q, s) => {
      const src = db.sources.must(p(q, 'id'));
      if (isActive(src.jobId)) throw bad('이미 분석 중입니다', 409);
      if (q.body?.agent) db.sources.update(src.id, (v) => (v.agent = String(q.body.agent)));
      retryAnalysis(src.id);
      s.json(db.sources.must(src.id));
    }),
  );
  r.delete(
    '/sources/:id',
    wrap((q, s) => {
      const src = db.sources.must(p(q, 'id'));
      if (isActive(src.jobId)) throw bad('분석 중에는 지울 수 없습니다', 409);
      if (q.query.techniques === '1') for (const t of src.techniqueIds) deleteTechnique(t);
      fs.rmSync(sourceDir(src.id), { recursive: true, force: true });
      db.sources.delete(src.id);
      s.json({ ok: true });
    }),
  );
  r.get('/sources/:id/strip/:idx', (q, s) => {
    const f = path.join(sourceDir(p(q, 'id')), 'frames', `scene_${String(Number(q.params.idx)).padStart(2, '0')}.jpg`);
    fs.existsSync(f) ? s.sendFile(f) : s.sendStatus(404);
  });

  // ---- library: techniques ----
  r.get('/techniques', (_q, s) => s.json(db.techniques.all().sort((a, b) => b.createdAt.localeCompare(a.createdAt))));
  r.get('/techniques/:id', wrap((q, s) => s.json(db.techniques.must(p(q, 'id')))));
  r.post(
    '/techniques',
    wrap((q, s) => {
      const b = q.body ?? {};
      const t: Technique = {
        id: newId('t'),
        name: str(b.name).trim() || '새 기법',
        category: normCategory(b.category),
        summary: str(b.summary),
        tags: Array.isArray(b.tags) ? b.tags.map(String) : [],
        skill: str(b.skill) || `# ${str(b.name) || '새 기법'}\n\n## 언제 쓰나\n\n## 어떻게 보이나\n\n## 움직임과 타이밍\n\n## 코드로 만들기\n`,
        opuscarStyle: str(b.opuscarStyle) || null,
        source: null,
        hasThumb: false,
        hasPreview: false,
        createdAt: now(),
        updatedAt: now(),
      };
      fs.mkdirSync(techniqueDir(t.id), { recursive: true });
      s.json(db.techniques.put(t));
    }),
  );
  r.put(
    '/techniques/:id',
    wrap((q, s) => {
      const b = q.body ?? {};
      s.json(
        db.techniques.update(p(q, 'id'), (t) => {
          if (typeof b.name === 'string') t.name = b.name.trim() || t.name;
          if (b.category) t.category = normCategory(b.category);
          if (typeof b.summary === 'string' && b.summary !== t.summary) {
            t.summary = b.summary;
            t.summaryEdited = true;
          }
          if (Array.isArray(b.tags)) t.tags = b.tags.map(String).filter(Boolean);
          if (typeof b.skill === 'string') t.skill = b.skill;
          if (b.opuscarStyle !== undefined) t.opuscarStyle = str(b.opuscarStyle) || null;
        }),
      );
    }),
  );
  r.delete(
    '/techniques/:id',
    wrap((q, s) => {
      deleteTechnique(p(q, 'id'));
      s.json({ ok: true });
    }),
  );
  r.post(
    '/techniques/:id/duplicate',
    wrap((q, s) => {
      const src = db.techniques.must(p(q, 'id'));
      const t: Technique = { ...structuredClone(src), id: newId('t'), name: `${src.name} (복사본)`, createdAt: now(), updatedAt: now() };
      fs.cpSync(techniqueDir(src.id), techniqueDir(t.id), { recursive: true });
      s.json(db.techniques.put(t));
    }),
  );
  r.post(
    '/techniques/:id/thumb',
    upload.single('file'),
    wrap((q, s) => {
      const id = p(q, 'id');
      db.techniques.must(id);
      if (!q.file) throw bad('이미지가 없습니다');
      fs.mkdirSync(techniqueDir(id), { recursive: true });
      fs.renameSync(q.file.path, path.join(techniqueDir(id), 'thumb.jpg'));
      s.json(db.techniques.update(id, (t) => (t.hasThumb = true)));
    }),
  );
  r.get('/techniques/:id/thumb', (q, s) => sendIf(s, path.join(techniqueDir(p(q, 'id')), 'thumb.jpg')));
  r.get('/techniques/:id/preview', (q, s) => sendIf(s, path.join(techniqueDir(p(q, 'id')), 'preview.mp4')));
  r.post('/techniques/:id/demo', wrap((q, s) => s.json(startDemo(p(q, 'id')))));
  r.get('/techniques/:id/demo.mp4', (q, s) => sendIf(s, demoFile(p(q, 'id'))));
  r.get(
    '/techniques/:id/skill.md',
    wrap((q, s) => {
      const t = db.techniques.must(p(q, 'id'));
      s.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      s.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(t.name)}.md`);
      s.send(t.skill);
    }),
  );

  // ---- clips (Create page) ----
  r.get('/clips', (_q, s) => s.json(db.clips.all().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  r.get('/clips/:id', wrap((q, s) => s.json(db.clips.must(p(q, 'id')))));
  r.post('/clips', wrap((q, s) => s.json(createClip(q.body ?? {}))));
  r.put(
    '/clips/:id',
    wrap((q, s) => {
      const b = q.body ?? {};
      s.json(
        db.clips.update(p(q, 'id'), (c) => {
          if (typeof b.title === 'string') c.title = b.title.trim() || c.title;
          if (typeof b.script === 'string') c.script = b.script;
          if (Array.isArray(b.techniqueIds)) c.techniqueIds = b.techniqueIds.map(String).filter((id: string) => db.techniques.get(id));
          if (Array.isArray(b.segments)) setSegments(c, b.segments);
          if (b.baseStyle !== undefined) c.baseStyle = str(b.baseStyle) || null;
          if (b.settings && typeof b.settings === 'object') c.settings = { ...c.settings, ...b.settings };
          if (b.sfx !== undefined) c.sfx = cleanCues(b.sfx);
          if (typeof b.agent === 'string' && b.agent) c.agent = b.agent;
          if (b.draftNotes) c.draftNotes = cleanNotes(b.draftNotes);
        }),
      );
    }),
  );
  r.delete(
    '/clips/:id',
    wrap((q, s) => {
      deleteClip(p(q, 'id'));
      s.json({ ok: true });
    }),
  );
  r.post(
    '/clips/:id/photos',
    upload.array('files', 50),
    wrap((q, s) => {
      const id = p(q, 'id');
      db.clips.must(id);
      // ?segment=<row id> also puts the photos in that row.
      const segment = str(q.query.segment) || null;
      for (const f of (q.files as Express.Multer.File[]) ?? []) addPhoto(id, f.path, fileName(f.originalname), segment);
      s.json(db.clips.must(id));
    }),
  );
  r.delete('/clips/:id/photos/:file', wrap((q, s) => s.json(removePhoto(p(q, 'id'), p(q, 'file')))));
  r.get('/clips/:id/photos/:file', (q, s) => sendIf(s, path.join(projectDir(p(q, 'id')), 'assets', path.basename(p(q, 'file')))));
  r.post('/clips/:id/generate', wrap((q, s) => s.json(generateClip(p(q, 'id')))));
  r.post('/clips/:id/remix', wrap((q, s) => s.json(remixClip(p(q, 'id')))));
  // Records (or reuses) the narration and rebuilds the preview mix; the clip's length comes from it.
  r.post(
    '/clips/:id/narration',
    wrap(async (q, s) => {
      const id = p(q, 'id');
      db.clips.must(id);
      s.json(await ensureNarration(id, {}, !!q.body?.force));
    }),
  );
  r.get('/clips/:id/narration/audio', (q, s) => {
    const id = p(q, 'id');
    if (!db.clips.get(id)) return s.sendStatus(404);
    const f = q.query.voice === '1' ? voiceFile(id) : fs.existsSync(mixFile(id)) ? mixFile(id) : voiceFile(id);
    sendIf(s, f);
  });
  r.post(
    '/clips/:id/sfx-files',
    upload.array('files', 20),
    wrap((q, s) => {
      const id = p(q, 'id');
      db.clips.must(id);
      for (const f of (q.files as Express.Multer.File[]) ?? []) addSfxFile(id, f.path, fileName(f.originalname));
      s.json(db.clips.must(id));
    }),
  );
  r.delete('/clips/:id/sfx-files/:file', wrap((q, s) => s.json(removeSfxFile(p(q, 'id'), p(q, 'file')))));
  r.get('/clips/:id/sfx-files/:file', (q, s) => sendIf(s, path.join(sfxUploadDir(p(q, 'id')), path.basename(p(q, 'file')))));
  r.post(
    '/clips/:id/revise',
    wrap((q, s) => {
      const id = p(q, 'id');
      const notes = cleanNotes(q.body?.notes ?? db.clips.must(id).draftNotes);
      s.json(reviseClip(id, notes));
    }),
  );
  r.get('/clips/:id/video/:n', (q, s) => {
    const vf = versionFile(p(q, 'id'), q.params.n === 'latest' ? null : Number(q.params.n));
    vf ? s.sendFile(vf.file) : s.sendStatus(404);
  });
  r.get(
    '/clips/:id/frame',
    wrap(async (q, s) => {
      const vf = versionFile(p(q, 'id'), q.query.v ? Number(q.query.v) : null);
      if (!vf) return s.sendStatus(404);
      const t = Math.max(0, Number(q.query.t) || 0);
      const f = path.join(dirs.uploads, `frame_${newId()}.jpg`);
      await frameAt(vf.file, Math.min(t, vf.v.duration - 0.05), f, 640);
      s.sendFile(f, () => fs.rmSync(f, { force: true }));
    }),
  );

  // ---- sequences (Merge page) ----
  const withLayout = (id: string) => {
    const seq = db.sequences.must(id);
    return { ...seq, layout: previewLayout(seq) };
  };
  r.get('/sequences', (_q, s) => s.json(db.sequences.all().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
  r.get('/sequences/:id', wrap((q, s) => s.json(withLayout(p(q, 'id')))));
  r.post('/sequences', wrap((q, s) => s.json(createSequence(q.body ?? {}))));
  r.put(
    '/sequences/:id',
    wrap((q, s) => {
      const id = p(q, 'id');
      const b = q.body ?? {};
      db.sequences.update(id, (v) => {
        if (typeof b.title === 'string') v.title = b.title.trim() || v.title;
        if (Array.isArray(b.items)) {
          const e = sanitizeEdit(b.items, b.transitions ?? v.transitions);
          v.items = e.items;
          v.transitions = e.transitions;
        } else if (Array.isArray(b.transitions)) v.transitions = sanitizeEdit(v.items, b.transitions).transitions;
        if (b.output) {
          const w = Math.round(Number(b.output.width) / 2) * 2;
          const h = Math.round(Number(b.output.height) / 2) * 2;
          const fps = Number(b.output.fps);
          if (w >= 16 && h >= 16 && w <= 7680 && h <= 7680) v.output = { ...v.output, width: w, height: h };
          if (fps >= 1 && fps <= 120) v.output.fps = fps;
        }
        if (typeof b.agent === 'string' && b.agent) v.agent = b.agent;
        if (b.draftNotes) v.draftNotes = cleanNotes(b.draftNotes);
      });
      s.json(withLayout(id));
    }),
  );
  r.delete(
    '/sequences/:id',
    wrap((q, s) => {
      deleteSequence(p(q, 'id'));
      s.json({ ok: true });
    }),
  );
  r.post('/sequences/:id/render', wrap((q, s) => s.json(renderSequence(p(q, 'id')))));
  r.post(
    '/sequences/:id/revise',
    wrap((q, s) => {
      const id = p(q, 'id');
      s.json(reviseSequence(id, cleanNotes(q.body?.notes ?? db.sequences.must(id).draftNotes)));
    }),
  );
  r.get('/sequences/:id/video/:n', (q, s) => {
    const vf = sequenceVersionFile(p(q, 'id'), q.params.n === 'latest' ? null : Number(q.params.n));
    vf ? s.sendFile(vf.file) : s.sendStatus(404);
  });

  r.use((_q: Request, s: Response) => s.status(404).json({ error: '없는 API입니다' }));
  r.use((err: any, _q: Request, s: Response, _n: NextFunction) => {
    const status = err?.status ?? 500;
    if (status >= 500) console.error(err);
    s.status(status).json({ error: String(err?.message || err) });
  });
  return r;
}

function sendIf(s: Response, f: string) {
  fs.existsSync(f) ? s.sendFile(f) : s.sendStatus(404);
}

function deleteTechnique(id: string) {
  if (!db.techniques.get(id)) return;
  fs.rmSync(techniqueDir(id), { recursive: true, force: true });
  db.techniques.delete(id);
  for (const c of db.clips.all())
    if (c.techniqueIds.includes(id) || c.segments?.some((g) => g.techniqueIds.includes(id)))
      db.clips.update(c.id, (v) => {
        v.techniqueIds = v.techniqueIds.filter((x) => x !== id);
        for (const g of v.segments ?? []) g.techniqueIds = g.techniqueIds.filter((x) => x !== id);
      });
  for (const src of db.sources.all()) if (src.techniqueIds.includes(id)) db.sources.update(src.id, (v) => (v.techniqueIds = v.techniqueIds.filter((x) => x !== id)));
}
