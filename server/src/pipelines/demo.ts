// "적용결과 미리보기": a short sample render that shows one technique applied,
// so the user can check a description before using it in a clip.

import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from '../config.ts';
import { db, now } from '../store.ts';
import { enqueue, isActive, type JobContext } from '../jobs.ts';
import { runAgentTask } from '../acp/agents.ts';
import { probe } from '../media/ffmpeg.ts';
import { run } from '../proc.ts';
import { libPath, opuscarStatus } from '../opuscar.ts';
import { demoPrompt, techniqueDoc } from '../prompts.ts';
import { techniqueDir } from './analyze.ts';
import type { Technique } from '../../../shared/types.ts';

export const demoDir = (techId: string) => path.join(techniqueDir(techId), 'demo');
export const demoFile = (techId: string) => path.join(techniqueDir(techId), 'demo.mp4');

const fail = (m: string, status = 400) => Object.assign(new Error(m), { status });

/** Sample length: a little longer than the slice it came from, 3–6 s. */
export function demoSeconds(t: Technique): number {
  const len = t.source ? t.source.end - t.source.start : 0;
  if (!(len > 0)) return 4;
  return Math.round(Math.min(6, Math.max(3, len + 1)) * 10) / 10;
}

/** The shared-style technique that goes with a segment technique, if any. */
export function commonFor(t: Technique): Technique | null {
  if (t.role !== 'segment' || !t.source?.sourceId) return null;
  const src = db.sources.get(t.source.sourceId);
  const cid = src?.commonTechniqueId;
  return cid && cid !== t.id ? db.techniques.get(cid) ?? null : null;
}

export function startDemo(techId: string): Technique {
  const t = db.techniques.must(techId);
  if (t.demo?.jobId && isActive(t.demo.jobId)) throw fail('이미 미리보기를 만들고 있어요', 409);
  if (!opuscarStatus().installed) throw fail('lemo-opuscar 라이브러리가 설치되어 있지 않습니다. 설정에서 먼저 설치해 주세요.');
  const job = enqueue('technique.demo', `적용결과 미리보기: ${t.name}`, techId, (ctx) => makeDemo(ctx, techId));
  return db.techniques.update(techId, (v) => {
    v.demo = { status: 'queued', jobId: job.id, summary: v.summary, updatedAt: now() };
  });
}

async function makeDemo(ctx: JobContext, techId: string) {
  const setDemo = (patch: Partial<NonNullable<Technique['demo']>>) =>
    db.techniques.get(techId) &&
    db.techniques.update(techId, (v) => {
      v.demo = { ...(v.demo ?? { status: 'working', updatedAt: now() }), ...patch, updatedAt: now() };
    });
  try {
    setDemo({ status: 'working', error: undefined });
    const t = db.techniques.must(techId);
    const dir = demoDir(techId);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'techniques'), { recursive: true });
    const files = ['techniques/01-effect.md'];
    fs.writeFileSync(path.join(dir, files[0]), techniqueDoc(t));
    const common = commonFor(t);
    if (common) {
      files.push('techniques/02-common.md');
      fs.writeFileSync(path.join(dir, files[1]), techniqueDoc(common));
    }
    const images = [t, common].filter((x): x is Technique => !!x?.hasThumb).map((x) => path.join(techniqueDir(x.id), 'thumb.jpg'));
    const lib = libPath();
    ctx.stage('AI가 미리보기 영상을 만드는 중');
    const src = t.source?.sourceId ? db.sources.get(t.source.sourceId) : null;
    await runAgentTask(ctx, {
      agentId: src?.agent || getSettings().defaultAgent,
      cwd: dir,
      prompt: demoPrompt({ lib, size: '1280x720', seconds: demoSeconds(t), files }),
      images,
    });
    const out = path.join(dir, 'out', 'clip.mp4');
    if (!fs.existsSync(out) && fs.existsSync(path.join(dir, 'build.sh'))) {
      ctx.stage('build.sh로 렌더링 중');
      await run('sh', ['build.sh'], { cwd: dir, env: { ...process.env, LIB: lib }, signal: ctx.signal, onLine: (l) => ctx.log('stderr', l.slice(0, 400)) });
    }
    if (!fs.existsSync(out) || !((await probe(out)).duration > 0)) throw new Error('에이전트가 out/clip.mp4를 만들지 못했습니다');
    fs.copyFileSync(out, demoFile(techId));
    setDemo({ status: 'ready' });
    ctx.log('info', '미리보기 영상을 만들었습니다');
  } catch (e: any) {
    setDemo({ status: 'error', error: String(e?.message || e) });
    throw e;
  }
}
