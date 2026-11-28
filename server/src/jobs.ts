import fs from 'node:fs';
import path from 'node:path';
import { dirs, getSettings } from './config.ts';
import { db, newId, now } from './store.ts';
import { emit } from './events.ts';
import type { Job, JobProgress, JobType, LogEntry, LogKind } from '../../shared/types.ts';

export interface JobContext {
  job: Job;
  signal: AbortSignal;
  log(kind: LogKind, text: string, key?: string): void;
  stage(text: string): void;
  /**
   * Updates job.progress. Moving to another step clears the per-step fields.
   * Saves at once on a step change, otherwise at most a few times a second.
   */
  progress(p: Partial<JobProgress>): void;
  /** Throws if the job was cancelled. */
  check(): void;
}

type Runner = (ctx: JobContext) => Promise<void>;

interface Pending {
  job: Job;
  run: Runner;
  ctrl: AbortController;
}

const queue: Pending[] = [];
const running = new Map<string, Pending>();

export class CancelledError extends Error {
  constructor() {
    super('취소되었습니다');
  }
}

const logFile = (id: string) => path.join(dirs.jobs, `${id}.jsonl`);

export function readLog(id: string): LogEntry[] {
  try {
    return fs
      .readFileSync(logFile(id), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function save(job: Job) {
  db.jobs.put(job);
  emit({ type: 'job', job });
}

/** On restart, anything that was running is marked as failed. */
export function recoverJobs() {
  for (const j of db.jobs.all()) {
    if (j.status === 'running' || j.status === 'queued') {
      j.status = 'error';
      j.error = '서버가 다시 시작되어 중단되었습니다';
      j.finishedAt = now();
      db.jobs.put(j);
    }
  }
}

export function enqueue(type: JobType, title: string, refId: string | undefined, run: Runner): Job {
  const job: Job = { id: newId('j'), type, title, refId, status: 'queued', createdAt: now() };
  save(job);
  queue.push({ job, run, ctrl: new AbortController() });
  pump();
  return job;
}

export function cancelJob(id: string): boolean {
  const qi = queue.findIndex((p) => p.job.id === id);
  if (qi >= 0) {
    const [p] = queue.splice(qi, 1);
    p.job.status = 'cancelled';
    p.job.finishedAt = now();
    save(p.job);
    return true;
  }
  const r = running.get(id);
  if (r) {
    r.ctrl.abort();
    return true;
  }
  return false;
}

export function isActive(id?: string) {
  if (!id) return false;
  return running.has(id) || queue.some((p) => p.job.id === id);
}

/** Resolves when the job finishes (any status). */
export function waitForJob(id: string): Promise<Job> {
  return new Promise((resolve) => {
    const check = () => {
      const j = db.jobs.get(id);
      if (j && (j.status === 'done' || j.status === 'error' || j.status === 'cancelled')) {
        resolve(j);
        return true;
      }
      return false;
    };
    if (check()) return;
    const t = setInterval(() => check() && clearInterval(t), 300);
  });
}

export function mergeProgress(prev: JobProgress | undefined, p: Partial<JobProgress>): JobProgress {
  const steps = p.steps ?? prev?.steps ?? [];
  const step = p.step ?? prev?.step ?? 0;
  const base = prev && prev.step === step ? prev : { steps, step };
  return { ...base, ...p, steps, step };
}

function pump() {
  const max = Math.max(1, getSettings().maxConcurrentJobs || 1);
  while (running.size < max && queue.length) {
    const p = queue.shift()!;
    running.set(p.job.id, p);
    void execute(p);
  }
}

async function execute(p: Pending) {
  const { job, ctrl } = p;
  job.status = 'running';
  job.startedAt = now();
  save(job);
  const out = fs.createWriteStream(logFile(job.id), { flags: 'a' });
  let progressTimer: NodeJS.Timeout | null = null;
  let lastProgressSave = 0;
  const saveProgress = () => {
    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = null;
    lastProgressSave = Date.now();
    save(job);
  };
  const ctx: JobContext = {
    job,
    signal: ctrl.signal,
    log(kind, text, key) {
      const entry: LogEntry = { t: Date.now(), kind, text, key };
      out.write(JSON.stringify(entry) + '\n');
      emit({ type: 'log', jobId: job.id, entry });
    },
    stage(text) {
      job.stage = text;
      save(job);
      ctx.log('stage', text);
    },
    progress(p) {
      const prev = job.progress;
      job.progress = mergeProgress(prev, p);
      if (!prev || job.progress.step !== prev.step) return saveProgress();
      const wait = 400 - (Date.now() - lastProgressSave);
      if (wait <= 0) saveProgress();
      else if (!progressTimer) progressTimer = setTimeout(saveProgress, wait);
    },
    check() {
      if (ctrl.signal.aborted) throw new CancelledError();
    },
  };
  try {
    await p.run(ctx);
    if (ctrl.signal.aborted) throw new CancelledError();
    job.status = 'done';
  } catch (e: any) {
    if (ctrl.signal.aborted || e instanceof CancelledError) {
      job.status = 'cancelled';
      ctx.log('error', '작업이 취소되었습니다');
    } else {
      job.status = 'error';
      job.error = String(e?.message || e);
      ctx.log('error', job.error);
      if (e?.stack) console.error(e.stack);
    }
  } finally {
    if (progressTimer) clearTimeout(progressTimer);
    job.finishedAt = now();
    out.end();
    running.delete(job.id);
    save(job);
    pump();
  }
}
