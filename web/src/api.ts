import { useCallback, useEffect, useRef, useState } from 'react';
import type { Job, LogEntry, ServerEvent } from '../../shared/types.ts';

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const r = await fetch('/api' + url, {
    method,
    headers: isForm || body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: isForm ? (body as FormData) : body === undefined ? undefined : JSON.stringify(body),
  });
  let j: any = null;
  try {
    j = await r.json();
  } catch {}
  if (!r.ok) throw new Error(j?.error || `${r.status} ${r.statusText}`);
  return j as T;
}

// ---- one shared event stream ----
type Listener = (ev: ServerEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
function ensureStream() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (m) => {
    try {
      const ev = JSON.parse(m.data) as ServerEvent;
      for (const l of listeners) l(ev);
    } catch {}
  };
  source.onerror = () => {
    // EventSource reconnects on its own; tell listeners to refresh when it does.
    source!.onopen = () => {
      for (const l of listeners) l({ type: 'changed', collection: 'settings' });
      for (const c of ['techniques', 'sources', 'clips', 'sequences'] as const) for (const l of listeners) l({ type: 'changed', collection: c });
    };
  };
}

export function useServerEvents(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ensureStream();
    const l: Listener = (ev) => ref.current(ev);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}

/** GET a resource and refetch it when the server says one of `collections` changed. */
export function useResource<T>(url: string | null, collections: string[] = []) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const load = useCallback(async () => {
    if (!url) return;
    try {
      setData(await api<T>('GET', url));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [url]);
  useEffect(() => {
    setData(undefined);
    void load();
  }, [load]);
  const key = collections.join(',');
  useServerEvents((ev) => {
    if (ev.type === 'changed' && key.split(',').includes(ev.collection)) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = window.setTimeout(load, 150);
    }
  });
  return { data, error, reload: load, setData };
}

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  useEffect(() => {
    api<Job[]>('GET', '/jobs').then(setJobs).catch(() => {});
  }, []);
  useServerEvents((ev) => {
    if (ev.type !== 'job') return;
    setJobs((js) => {
      const i = js.findIndex((j) => j.id === ev.job.id);
      if (i < 0) return [ev.job, ...js];
      const next = js.slice();
      next[i] = ev.job;
      return next;
    });
  });
  return jobs;
}

/** Streams a job's state and log. */
export function useJobLog(jobId: string | null | undefined) {
  const [job, setJob] = useState<Job | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  useEffect(() => {
    setLog([]);
    setJob(null);
    if (!jobId) return;
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as ServerEvent;
      if (ev.type === 'job') setJob(ev.job);
      if (ev.type === 'log') setLog((l) => (l.length > 4000 ? [...l.slice(-3000), ev.entry] : [...l, ev.entry]));
    };
    return () => es.close();
  }, [jobId]);
  return { job, log };
}

export function useDebounced<T>(fn: (v: T) => void, ms = 500) {
  const t = useRef<number | null>(null);
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(
    (v: T) => {
      if (t.current) clearTimeout(t.current);
      t.current = window.setTimeout(() => ref.current(v), ms);
    },
    [ms],
  );
}

export const newNoteId = () => 'n' + Math.random().toString(36).slice(2, 10);
