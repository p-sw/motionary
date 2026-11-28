import fs from 'node:fs';
import path from 'node:path';
import { dirs, getSettings } from '../config.ts';
import { db, newId, now } from '../store.ts';
import { enqueue, isActive, type JobContext } from '../jobs.ts';
import { runAgentTask } from '../acp/agents.ts';
import { frameAt, joinParts, normalizeClip, probe } from '../media/ffmpeg.ts';
import { computeLayout, effectiveTransition, layoutDuration, routeNotes, type LayoutInput } from '../../../shared/timeline.ts';
import { sequenceInstructions, sequenceRevisionPrompt, notesText } from '../prompts.ts';
import { revise as reviseClipInJob, versionFile } from './clip.ts';
import { tryJson } from './analyze.ts';
import type { LayoutEntry, Sequence, SequenceItem, SequenceVersion, TimeNote, Transition } from '../../../shared/types.ts';

export const seqDir = (id: string) => path.join(dirs.sequences, id);
const versionsDir = (id: string) => path.join(seqDir(id), 'versions');
const workDir = (id: string) => path.join(seqDir(id), 'work');
const pad = (n: number) => String(n).padStart(2, '0');

const bad = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

export function createSequence(input: { title?: string; clipIds?: string[]; agent?: string }): Sequence {
  const items: SequenceItem[] = (input.clipIds ?? []).filter((id) => db.clips.get(id)).map((clipId) => ({ id: newId('i'), clipId, version: null, trimStart: 0, trimEnd: null }));
  const seq: Sequence = {
    id: newId('q'),
    title: input.title?.trim() || '새 합치기',
    items,
    transitions: items.slice(1).map(() => ({ type: 'cut', duration: 0.5 })),
    output: { width: 1920, height: 1080, fps: 24 },
    agent: input.agent || getSettings().defaultAgent,
    status: 'draft',
    versions: [],
    draftNotes: [],
    createdAt: now(),
    updatedAt: now(),
  };
  fs.mkdirSync(versionsDir(seq.id), { recursive: true });
  return db.sequences.put(seq);
}

/** Keeps transitions aligned with items after an edit. */
export function sanitizeEdit(items: any[], transitions: any[]): { items: SequenceItem[]; transitions: Transition[] } {
  const seen = new Set<string>();
  const outItems: SequenceItem[] = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !db.clips.get(String(it.clipId))) continue;
    let id = String(it.id || newId('i'));
    if (seen.has(id)) id = newId('i');
    seen.add(id);
    const trimStart = Math.max(0, Number(it.trimStart) || 0);
    const te = it.trimEnd == null || it.trimEnd === '' ? null : Number(it.trimEnd);
    outItems.push({
      id,
      clipId: String(it.clipId),
      version: it.version == null || it.version === '' ? null : Number(it.version),
      trimStart,
      trimEnd: te != null && Number.isFinite(te) && te > trimStart ? te : null,
    });
  }
  const outTr: Transition[] = [];
  for (let i = 0; i < Math.max(0, outItems.length - 1); i++) {
    const t = Array.isArray(transitions) ? transitions[i] : undefined;
    const type = ['cut', 'fade', 'crossfade'].includes(t?.type) ? t.type : 'cut';
    const duration = Math.min(5, Math.max(0, Number(t?.duration ?? 0.5) || 0));
    outTr.push({ type, duration });
  }
  return { items: outItems, transitions: outTr };
}

function resolveInputs(seq: Sequence): { inputs: LayoutInput[]; files: string[] } {
  const inputs: LayoutInput[] = [];
  const files: string[] = [];
  for (const it of seq.items) {
    const c = db.clips.get(it.clipId);
    if (!c) throw bad(`클립을 찾을 수 없습니다: ${it.clipId}`);
    const vf = versionFile(it.clipId, it.version);
    if (!vf) throw bad(`"${c.title}" 클립에 ${it.version ? `버전 ${it.version}이` : '만들어진 영상이'} 없습니다`);
    inputs.push({ itemId: it.id, clipId: it.clipId, version: vf.v.n, clipDuration: vf.v.duration, trimStart: it.trimStart, trimEnd: it.trimEnd });
    files.push(vf.file);
  }
  return { inputs, files };
}

export function previewLayout(seq: Sequence): LayoutEntry[] {
  try {
    const { inputs } = resolveInputs(seq);
    return computeLayout(inputs, seq.transitions);
  } catch {
    return [];
  }
}

function assertIdle(seq: Sequence) {
  if (isActive(seq.jobId)) throw bad('이미 작업 중입니다', 409);
}

export function renderSequence(id: string): Sequence {
  const seq = db.sequences.must(id);
  assertIdle(seq);
  if (!seq.items.length) throw bad('합칠 클립을 먼저 추가해 주세요');
  resolveInputs(seq);
  const job = enqueue('sequence.render', `합치기: ${seq.title}`, id, async (ctx) => {
    try {
      db.sequences.update(id, (v) => (v.status = 'working'));
      await render(ctx, id, []);
    } catch (e: any) {
      fail(id, e);
      throw e;
    }
  });
  return db.sequences.update(id, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
  });
}

function fail(id: string, e: any) {
  db.sequences.update(id, (v) => {
    v.status = v.versions.length ? 'ready' : 'error';
    v.error = String(e?.message || e);
  });
}

async function render(ctx: JobContext, id: string, notes: TimeNote[]): Promise<SequenceVersion> {
  const seq = db.sequences.must(id);
  const { inputs, files } = resolveInputs(seq);
  const layout = computeLayout(inputs, seq.transitions);
  const tmp = path.join(seqDir(id), 'tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const parts = [];
  const joins: number[] = [];
  for (let i = 0; i < layout.length; i++) {
    ctx.check();
    ctx.stage(`클립 맞추는 중 (${i + 1}/${layout.length})`);
    const e = layout[i];
    const len = e.trimEnd - e.trimStart;
    const before = i > 0 ? effectiveTransition(seq.transitions[i - 1], layout[i - 1].trimEnd - layout[i - 1].trimStart, len) : null;
    const after = i < layout.length - 1 ? effectiveTransition(seq.transitions[i], len, layout[i + 1].trimEnd - layout[i + 1].trimStart) : null;
    const out = path.join(tmp, `part_${pad(i)}.mp4`);
    await normalizeClip(
      files[i],
      out,
      {
        ...seq.output,
        trimStart: e.trimStart,
        trimEnd: e.trimEnd,
        fadeIn: before?.type === 'fade' ? before.duration : 0,
        fadeOut: after?.type === 'fade' ? after.duration : 0,
      },
      ctx.signal,
    );
    parts.push({ file: out, duration: (await probe(out)).duration || len });
    if (after) joins.push(after.type === 'crossfade' ? after.duration : 0);
  }
  ctx.stage('하나의 영상으로 합치는 중');
  const n = (seq.versions[seq.versions.length - 1]?.n ?? 0) + 1;
  const file = `v${pad(n)}.mp4`;
  fs.mkdirSync(versionsDir(id), { recursive: true });
  await joinParts(parts, joins, path.join(versionsDir(id), file), ctx.signal);
  fs.rmSync(tmp, { recursive: true, force: true });
  const info = await probe(path.join(versionsDir(id), file));
  const v: SequenceVersion = { n, file, duration: info.duration || layoutDuration(layout), createdAt: now(), layout, notes, jobId: ctx.job.id };
  db.sequences.update(id, (x) => {
    x.versions.push(v);
    x.status = 'ready';
    x.draftNotes = x.draftNotes.filter((d) => !notes.some((m) => m.id === d.id));
  });
  ctx.log('info', `합친 영상 버전 ${n} 저장 (${v.duration.toFixed(1)}초)`);
  return v;
}

/**
 * Routes each note to the clip it falls in (converted to clip time), revises
 * those clips, applies edit-level notes with an agent, then re-renders.
 */
export function reviseSequence(id: string, notes: TimeNote[]): Sequence {
  const seq = db.sequences.must(id);
  assertIdle(seq);
  const last = seq.versions[seq.versions.length - 1];
  if (!last) throw bad('먼저 합친 영상을 만들어 주세요');
  const clean = notes.filter((n) => n.text?.trim() || n.techniqueIds?.length);
  if (!clean.length) throw bad('수정 내용이 없습니다');
  const { perClip, sequenceNotes } = routeNotes(last.layout, clean);
  for (const g of perClip) {
    const c = db.clips.get(g.clipId);
    if (c && isActive(c.jobId)) throw bad(`"${c.title}" 클립이 작업 중입니다`, 409);
  }
  const job = enqueue('sequence.revise', `합친 영상 수정: ${seq.title}`, id, async (ctx) => {
    try {
      db.sequences.update(id, (v) => (v.status = 'working'));
      for (const g of perClip) {
        const c = db.clips.must(g.clipId);
        ctx.stage(`"${c.title}" 클립 수정 중`);
        ctx.log('info', `"${c.title}" 클립에 보낼 수정 (클립 시간 기준):\n${notesText(g.notes)}`);
        db.clips.update(g.clipId, (v) => (v.jobId = ctx.job.id));
        await reviseClipInJob(ctx, g.clipId, g.notes);
        const newest = db.clips.must(g.clipId).versions.at(-1)!.n;
        // Items pinned to an older version of this clip move to the fixed one.
        db.sequences.update(id, (v) => {
          for (const it of v.items) if (g.itemIds.has(it.id) && it.version != null) it.version = newest;
        });
      }
      if (sequenceNotes.length) await editWithAgent(ctx, id, sequenceNotes, last);
      ctx.stage('다시 합치는 중');
      await render(ctx, id, clean);
    } catch (e: any) {
      fail(id, e);
      throw e;
    }
  });
  return db.sequences.update(id, (v) => {
    v.jobId = job.id;
    v.status = 'queued';
    v.error = undefined;
  });
}

async function editWithAgent(ctx: JobContext, id: string, notes: TimeNote[], last: SequenceVersion) {
  const seq = db.sequences.must(id);
  const dir = workDir(id);
  const round = seq.versions.length;
  const rdir = path.join(dir, 'revisions', `r${pad(round)}`);
  fs.mkdirSync(rdir, { recursive: true });
  ctx.stage('편집 수정 준비 중');
  const stills: string[] = [];
  const current = path.join(versionsDir(id), last.file);
  for (let i = 0; i < notes.length; i++) {
    const f = path.join(rdir, `note${pad(i + 1)}_${notes[i].start.toFixed(2)}s.jpg`);
    try {
      await frameAt(current, Math.min(notes[i].start, last.duration - 0.05), f, 960);
      stills.push(f);
    } catch {}
  }
  const titles: Record<string, string> = {};
  const clips: any[] = [];
  for (const it of seq.items) {
    const c = db.clips.get(it.clipId);
    if (!c) continue;
    titles[c.id] = c.title;
    if (!clips.some((x) => x.clipId === c.id)) clips.push({ clipId: c.id, title: c.title, versions: c.versions.map((v) => ({ n: v.n, duration: v.duration })) });
  }
  fs.writeFileSync(path.join(dir, 'SEQUENCE.md'), sequenceInstructions(seq, last.layout, titles));
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) fs.writeFileSync(path.join(dir, f), 'Read SEQUENCE.md in this folder.\n');
  fs.writeFileSync(path.join(dir, 'clips.json'), JSON.stringify(clips, null, 2));
  const seqFile = path.join(dir, 'sequence.json');
  fs.writeFileSync(seqFile, JSON.stringify({ items: seq.items, transitions: seq.transitions }, null, 2));
  ctx.stage('AI가 편집을 고치는 중');
  const r = await runAgentTask(ctx, { agentId: seq.agent, cwd: dir, prompt: sequenceRevisionPrompt(round, notes, path.relative(dir, rdir)), images: stills });
  const parsed = tryJson(fs.readFileSync(seqFile, 'utf8')) ?? tryJson(r.text);
  if (!parsed?.items) throw new Error('에이전트가 sequence.json을 올바르게 고치지 못했습니다');
  const edit = sanitizeEdit(parsed.items, parsed.transitions);
  if (!edit.items.length) throw new Error('수정된 편집에 클립이 하나도 없습니다');
  db.sequences.update(id, (v) => {
    v.items = edit.items;
    v.transitions = edit.transitions;
  });
  ctx.log('info', `편집 수정 반영: 클립 ${edit.items.length}개`);
}

export function deleteSequence(id: string) {
  const s = db.sequences.must(id);
  if (isActive(s.jobId)) throw bad('작업 중에는 지울 수 없습니다', 409);
  fs.rmSync(seqDir(id), { recursive: true, force: true });
  db.sequences.delete(id);
}

export function sequenceVersionFile(id: string, n?: number | null) {
  const s = db.sequences.must(id);
  const v = n == null ? s.versions.at(-1) : s.versions.find((x) => x.n === n);
  return v ? { v, file: path.join(versionsDir(id), v.file) } : null;
}
