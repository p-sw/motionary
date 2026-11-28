import { useEffect, useMemo, useState } from 'react';
import { api, useJobLog } from '../api.ts';
import { foldLog } from './common.tsx';
import type { Job, LogEntry } from '../../../shared/types.ts';

function useNow(active: boolean, ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

export function fmtElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}시간 ${m}분`;
  if (m) return `${m}분 ${String(sec).padStart(2, '0')}초`;
  return `${sec}초`;
}

/** 0..1 within the current step, or null when the step can't say. */
export function stepFraction(p: Job['progress']): number | null {
  if (!p) return null;
  if (typeof p.percent === 'number') return Math.min(1, Math.max(0, p.percent / 100));
  if (typeof p.current === 'number' && p.total) return Math.min(1, Math.max(0, p.current / p.total));
  return null;
}

const activityKinds = new Set<LogEntry['kind']>(['tool', 'message', 'plan', 'info', 'error']);
const oneLine = (t: string, max = 160) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > max ? '…' + s.slice(-max) : s;
};

/** The most recent things the job did, newest last. */
export function recentActivity(log: LogEntry[], n = 4): LogEntry[] {
  return foldLog(log)
    .filter((e) => activityKinds.has(e.kind) && e.text.trim())
    .slice(-n);
}

const activityLabel: Partial<Record<LogEntry['kind'], string>> = { tool: '도구', message: 'AI', plan: '계획', info: '정보', error: '오류' };

/**
 * Live progress for a running job: its steps, a bar for the current step,
 * elapsed time and the latest agent activity.
 */
export function JobProgressView({ jobId, onOpenLog }: { jobId: string; onOpenLog?: () => void }) {
  const { job, log } = useJobLog(jobId);
  const running = job?.status === 'running';
  const now = useNow(running);
  const activity = useMemo(() => recentActivity(log), [log]);
  if (!job) return <div className="jobprog muted small">진행 상황 불러오는 중…</div>;
  if (job.status === 'queued')
    return (
      <div className="jobprog">
        <div className="row gap small">
          <span className="dot queued" /> <span className="grow">대기 중 · 앞선 작업이 끝나면 시작해요</span>
          <button className="btn small ghost" onClick={() => api('POST', `/jobs/${job.id}/cancel`)}>
            취소
          </button>
        </div>
      </div>
    );
  const p = job.progress;
  const frac = stepFraction(p);
  const started = job.startedAt ? Date.parse(job.startedAt) : null;
  const ended = job.finishedAt ? Date.parse(job.finishedAt) : null;
  const elapsed = started ? (ended ?? now) - started : 0;
  return (
    <div className="jobprog">
      {p && p.steps.length > 0 && (
        <ol className="jobprog-steps">
          {p.steps.map((label, i) => {
            const state = i < p.step || job.status === 'done' ? 'done' : i === p.step ? (running ? 'on' : job.status) : 'todo';
            return (
              <li key={label} className={`st-${state}`}>
                <span className="jobprog-mark">{state === 'done' ? '✓' : i + 1}</span>
                <span className="jobprog-label">{label}</span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="row gap small">
        <b className="grow">
          {p ? p.steps[p.step] : job.stage || '진행 중'}
          {p && typeof p.current === 'number' && p.total ? (
            <span className="muted">
              {' '}
              · {p.current}/{p.total}
            </span>
          ) : null}
          {frac != null && typeof p?.percent === 'number' ? <span className="muted"> · {Math.floor(p.percent)}%</span> : null}
        </b>
        {started && <span className="muted tiny">{fmtElapsed(elapsed)} 경과</span>}
      </div>
      <div className={`jobprog-bar ${frac == null && running ? 'indeterminate' : ''}`}>
        <div style={{ width: frac == null ? undefined : `${frac * 100}%` }} />
      </div>
      {p?.detail && <div className="muted small clamp1">{p.detail}</div>}
      {activity.length > 0 && (
        <div className="jobprog-activity">
          {activity.map((e, i) => (
            <div key={i} className={`log-${e.kind} ${i === activity.length - 1 && running ? 'latest' : ''}`}>
              {activityLabel[e.kind] && <span className="log-kind">{activityLabel[e.kind]}</span>}
              {oneLine(e.text)}
            </div>
          ))}
        </div>
      )}
      <div className="row gap small-gap">
        {onOpenLog && (
          <button className="btn small ghost" onClick={onOpenLog}>
            전체 기록 보기
          </button>
        )}
        {running && (
          <button className="btn small ghost" onClick={() => api('POST', `/jobs/${job.id}/cancel`)}>
            분석 취소
          </button>
        )}
      </div>
    </div>
  );
}
