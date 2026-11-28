import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { marked } from 'marked';
import { api, useJobLog, useResource } from '../api.ts';
import type { JobStatus, LogEntry, Settings, WorkStatus } from '../../../shared/types.ts';

export const jobStatusLabel: Record<JobStatus, string> = {
  queued: '대기 중',
  running: '진행 중',
  done: '완료',
  error: '실패',
  cancelled: '취소됨',
};

export const workStatusLabel: Record<WorkStatus, string> = {
  draft: '준비 중',
  queued: '대기 중',
  working: '작업 중',
  ready: '완료',
  error: '실패',
};

export function StatusBadge({ status }: { status: WorkStatus | string }) {
  const label = (workStatusLabel as any)[status] ?? (jobStatusLabel as any)[status] ?? status;
  return <span className={`badge st-${status}`}>{label}</span>;
}

export function Modal({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="btn ghost small" onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => marked.parse(text || '', { async: false }) as string, [text]);
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

const kindLabel: Partial<Record<LogEntry['kind'], string>> = { tool: '도구', thought: '생각', plan: '계획', stderr: '출력', cmd: '실행', error: '오류', stage: '단계' };

/** Folds a raw job log into readable lines: tool updates replace their call, message chunks join. */
export function foldLog(log: LogEntry[]): LogEntry[] {
  const out: LogEntry[] = [];
  const byKey = new Map<string, number>();
  for (const e of log) {
    if (e.key && byKey.has(e.key)) {
      out[byKey.get(e.key)!] = e;
      continue;
    }
    const last = out[out.length - 1];
    if (last && (e.kind === 'message' || e.kind === 'thought') && last.kind === e.kind && !last.key) {
      out[out.length - 1] = { ...last, text: last.text + e.text };
      continue;
    }
    if (e.key) byKey.set(e.key, out.length);
    out.push(e);
  }
  return out;
}

export function JobLog({ jobId, compact }: { jobId: string | null | undefined; compact?: boolean }) {
  const { job, log } = useJobLog(jobId);
  const [showRaw, setShowRaw] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lines = useMemo(() => foldLog(log).filter((e) => showRaw || (e.kind !== 'stderr' && e.kind !== 'thought')), [log, showRaw]);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  if (!jobId) return <div className="muted pad">작업 기록이 없습니다</div>;
  return (
    <div className="joblog">
      <div className="joblog-head">
        {job && (
          <>
            <span className={`dot ${job.status}`} /> <b>{jobStatusLabel[job.status]}</b>
            {job.stage && job.status === 'running' && <span className="muted"> · {job.stage}</span>}
          </>
        )}
        <span className="grow" />
        <label className="small muted">
          <input type="checkbox" checked={showRaw} onChange={(e) => setShowRaw(e.target.checked)} /> 자세히
        </label>
        {job && (job.status === 'running' || job.status === 'queued') && (
          <button className="btn small ghost" onClick={() => api('POST', `/jobs/${job.id}/cancel`)}>
            취소
          </button>
        )}
      </div>
      <div
        className={`joblog-body ${compact ? 'compact' : ''}`}
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {lines.map((e, i) => (
          <div key={i} className={`log-${e.kind}`}>
            {kindLabel[e.kind] && <span className="log-kind">{kindLabel[e.kind]}</span>}
            {e.text}
          </div>
        ))}
        {job?.status === 'error' && job.error && <div className="log-error">{job.error}</div>}
      </div>
    </div>
  );
}

export function JobLogModal({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  return (
    <Modal title="작업 기록" onClose={onClose} wide>
      <JobLog jobId={jobId} />
    </Modal>
  );
}

export function AgentSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data } = useResource<Settings>('/settings', ['settings']);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} title="이 작업을 맡을 AI">
      {(data?.agents ?? []).map((a) => (
        <option key={a.id} value={a.id} disabled={!a.enabled}>
          {a.label}
          {!a.enabled ? ' (꺼짐)' : ''}
        </option>
      ))}
      {!data && <option value={value}>{value}</option>}
    </select>
  );
}

export function useDefaultAgent() {
  const { data } = useResource<Settings>('/settings', ['settings']);
  return data?.defaultAgent;
}

export function ErrorNote({ text }: { text?: string | null }) {
  if (!text) return null;
  return <div className="error-note">{text}</div>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function useAsync() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}
