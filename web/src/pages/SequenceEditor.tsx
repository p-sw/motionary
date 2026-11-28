import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useDebounced, useResource } from '../api.ts';
import { AgentSelect, ErrorNote, JobLog, StatusBadge, useAsync } from '../components/common.tsx';
import VideoEditor from '../components/VideoEditor.tsx';
import { fmtTime, locate } from '../../../shared/timeline.ts';
import type { Clip, LayoutEntry, Sequence, SequenceItem, TimeNote, Transition } from '../../../shared/types.ts';

type SeqWithLayout = Sequence & { layout: LayoutEntry[] };

export default function SequenceEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: seq, error: loadError, setData } = useResource<SeqWithLayout>(`/sequences/${id}`, ['sequences', 'clips']);
  const { data: clips } = useResource<Clip[]>('/clips', ['clips']);
  const [notes, setNotes] = useState<TimeNote[]>([]);
  const [viewN, setViewN] = useState<number | null>(null);
  const lastVersions = useRef(-1);
  const { busy, error, run } = useAsync();
  const clipById = useMemo(() => new Map((clips ?? []).map((c) => [c.id, c])), [clips]);

  useEffect(() => {
    if (!seq) return;
    if (seq.versions.length !== lastVersions.current) {
      lastVersions.current = seq.versions.length;
      setNotes(seq.draftNotes);
      setViewN(null);
    }
  }, [seq]);

  const saveNotes = useDebounced((n: TimeNote[]) => api('PUT', `/sequences/${id}`, { draftNotes: n }).catch(() => {}), 600);
  const put = (body: Partial<Sequence>) => run(async () => setData(await api('PUT', `/sequences/${id}`, body)));

  if (loadError) return <div className="page empty">{loadError}</div>;
  if (!seq) return <div className="page muted">불러오는 중…</div>;

  const working = seq.status === 'queued' || seq.status === 'working';
  const latest = seq.versions.at(-1);
  const view = seq.versions.find((v) => v.n === viewN) ?? latest;
  const isLatest = !!view && view.n === latest?.n;
  const ready = (clips ?? []).filter((c) => c.versions.length > 0);
  const title = (clipId: string) => clipById.get(clipId)?.title ?? '(삭제된 클립)';

  const setItems = (items: SequenceItem[], transitions: Transition[] = seq.transitions) => {
    // Keep one transition per gap, carrying over the existing ones.
    const tr = items.slice(1).map((_, i) => transitions[i] ?? { type: 'cut' as const, duration: 0.5 });
    setData({ ...seq, items, transitions: tr });
    put({ items, transitions: tr });
  };
  const addClip = (clipId: string) => setItems([...seq.items, { id: 'i' + Math.random().toString(36).slice(2, 9), clipId, version: null, trimStart: 0, trimEnd: null }]);
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= seq.items.length) return;
    const items = seq.items.slice();
    [items[i], items[j]] = [items[j], items[i]];
    setItems(items);
  };
  const updateItem = (i: number, p: Partial<SequenceItem>) => setItems(seq.items.map((it, k) => (k === i ? { ...it, ...p } : it)));
  const updateTr = (i: number, p: Partial<Transition>) => {
    const tr = seq.transitions.map((t, k) => (k === i ? { ...t, ...p } : t));
    setData({ ...seq, transitions: tr });
    put({ transitions: tr });
  };
  const total = seq.layout.length ? Math.max(...seq.layout.map((e) => e.end)) : 0;

  const describe = (n: TimeNote) => {
    if (n.scope === 'sequence') return '편집 수정 (AI가 순서·자르기·전환을 고침)';
    if (!view) return null;
    const h = locate(view.layout, n.start);
    if (!h) return null;
    return `"${title(h.entry.clipId)}" 클립의 ${fmtTime(h.local)} 지점을 수정`;
  };

  return (
    <div className="page editor-page">
      <div className="editor-head">
        <Link to="/merge" className="btn ghost small">
          ← 목록
        </Link>
        <input className="title-input" defaultValue={seq.title} key={seq.title} onBlur={(e) => e.target.value.trim() && e.target.value !== seq.title && put({ title: e.target.value.trim() })} />
        <StatusBadge status={seq.status} />
        <span className="grow" />
        {seq.versions.length > 0 && (
          <select value={view?.n} onChange={(e) => setViewN(Number(e.target.value))}>
            {seq.versions
              .slice()
              .reverse()
              .map((v) => (
                <option key={v.n} value={v.n}>
                  버전 {v.n}
                  {v.n === latest?.n ? ' (최신)' : ''} · {fmtTime(v.duration, false)}
                </option>
              ))}
          </select>
        )}
        <AgentSelect value={seq.agent} onChange={(agent) => put({ agent })} />
        {view && (
          <a className="btn ghost small" href={`/api/sequences/${id}/video/${view.n}`} download={`${seq.title}-v${view.n}.mp4`}>
            내려받기
          </a>
        )}
        <button className="btn ghost small danger" disabled={working} onClick={() => confirm('이 합치기를 지울까요? (클립은 남아요)') && run(async () => (await api('DELETE', `/sequences/${id}`), nav('/merge')))}>
          삭제
        </button>
      </div>
      <ErrorNote text={error} />
      {seq.error && !working && <ErrorNote text={`마지막 작업 실패: ${seq.error}`} />}

      <div className="card">
        <div className="row gap wrap">
          <h3 className="grow">트랙 {total > 0 && <span className="muted small">· 예상 길이 {fmtTime(total)}</span>}</h3>
          <label className="small">
            출력
            <select
              value={`${seq.output.width}x${seq.output.height}`}
              disabled={working}
              onChange={(e) => {
                const [width, height] = e.target.value.split('x').map(Number);
                put({ output: { ...seq.output, width, height } });
              }}
            >
              <option value="1920x1080">1920×1080 가로</option>
              <option value="1080x1920">1080×1920 세로</option>
              <option value="1080x1080">1080×1080 정사각</option>
              <option value="1280x720">1280×720</option>
              <option value="3840x2160">3840×2160 (4K)</option>
            </select>
          </label>
          <label className="small">
            fps
            <select value={seq.output.fps} disabled={working} onChange={(e) => put({ output: { ...seq.output, fps: Number(e.target.value) } })}>
              {[24, 25, 30, 60].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <button className="btn primary" disabled={working || busy || !seq.items.length} onClick={() => run(async () => setData({ ...(await api<Sequence>('POST', `/sequences/${id}/render`)), layout: seq.layout }))}>
            {working ? '작업 중…' : latest ? '다시 합치기' : '합치기'}
          </button>
        </div>
        <div className="track">
          {!seq.items.length && <div className="muted small pad">아래에서 클립을 추가하세요.</div>}
          {seq.items.map((it, i) => {
            const c = clipById.get(it.clipId);
            const entry = seq.layout.find((e) => e.itemId === it.id);
            const durs = c?.versions.find((v) => v.n === (it.version ?? c.versions.at(-1)?.n))?.duration ?? 0;
            return (
              <div key={it.id} className="track-wrap">
                {i > 0 && (
                  <div className="transition">
                    <select value={seq.transitions[i - 1]?.type ?? 'cut'} disabled={working} onChange={(e) => updateTr(i - 1, { type: e.target.value as any })}>
                      <option value="cut">컷</option>
                      <option value="fade">페이드(검정)</option>
                      <option value="crossfade">크로스페이드</option>
                    </select>
                    {seq.transitions[i - 1]?.type !== 'cut' && (
                      <input type="number" step={0.1} min={0.1} max={5} value={seq.transitions[i - 1]?.duration ?? 0.5} disabled={working} onChange={(e) => updateTr(i - 1, { duration: Number(e.target.value) })} title="전환 길이(초)" />
                    )}
                  </div>
                )}
                <div className="track-item">
                  <div className="row gap">
                    <b className="grow clamp1">
                      {i + 1}. {title(it.clipId)}
                    </b>
                    <button className="btn ghost tiny" disabled={working} onClick={() => move(i, -1)}>
                      ←
                    </button>
                    <button className="btn ghost tiny" disabled={working} onClick={() => move(i, 1)}>
                      →
                    </button>
                    <button className="btn ghost tiny" disabled={working} onClick={() => setItems(seq.items.filter((_, k) => k !== i))}>
                      ✕
                    </button>
                  </div>
                  <div className="row gap small">
                    <select value={it.version ?? ''} disabled={working} onChange={(e) => updateItem(i, { version: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">최신 버전</option>
                      {(c?.versions ?? []).map((v) => (
                        <option key={v.n} value={v.n}>
                          버전 {v.n}
                        </option>
                      ))}
                    </select>
                    <Link className="tiny" to={`/create/${it.clipId}`}>
                      클립 열기
                    </Link>
                  </div>
                  <div className="row gap small trim">
                    <span className="muted">자르기</span>
                    <input type="number" step={0.1} min={0} value={it.trimStart} disabled={working} onChange={(e) => updateItem(i, { trimStart: Math.max(0, Number(e.target.value) || 0) })} />
                    <span className="muted">~</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      placeholder={durs ? durs.toFixed(1) : '끝'}
                      value={it.trimEnd ?? ''}
                      disabled={working}
                      onChange={(e) => updateItem(i, { trimEnd: e.target.value === '' ? null : Number(e.target.value) })}
                    />
                    <span className="muted">초</span>
                  </div>
                  {entry && (
                    <div className="muted tiny">
                      합친 영상 {fmtTime(entry.start)}–{fmtTime(entry.end)}
                    </div>
                  )}
                  {c && c.status !== 'ready' && <StatusBadge status={c.status} />}
                </div>
              </div>
            );
          })}
        </div>
        <details className="bin" open={!seq.items.length}>
          <summary>클립 추가 ({ready.length}개 사용 가능)</summary>
          <div className="bin-list">
            {!ready.length && <div className="muted small pad">아직 완성된 클립이 없어요. 만들기 페이지에서 먼저 만드세요.</div>}
            {ready.map((c) => (
              <button key={c.id} className="bin-item" disabled={working} onClick={() => addClip(c.id)}>
                <video src={`/api/clips/${c.id}/video/latest#t=0.5`} muted preload="metadata" />
                <span className="small clamp1">{c.title}</span>
                <span className="muted tiny">
                  버전 {c.versions.at(-1)!.n} · {fmtTime(c.versions.at(-1)!.duration, false)}
                </span>
              </button>
            ))}
          </div>
        </details>
      </div>

      {view ? (
        <div className="work-layout">
          <div className="work-main">
            <VideoEditor
              key={view.n}
              src={`/api/sequences/${id}/video/${view.n}`}
              duration={view.duration}
              fps={seq.output.fps}
              segments={view.layout.map((e, i) => ({ start: e.start, end: e.end, label: title(e.clipId), sub: `버전 ${e.version}`, lane: i % 2 }))}
              notes={isLatest ? notes : view.notes}
              readOnly={!isLatest || working}
              allowScope
              describeTarget={describe}
              onNotesChange={
                isLatest
                  ? (n) => {
                      setNotes(n);
                      saveNotes(n);
                    }
                  : () => {}
              }
              onSubmit={(readyNotes) =>
                run(async () => {
                  await api('PUT', `/sequences/${id}`, { draftNotes: notes });
                  setData({ ...(await api<Sequence>('POST', `/sequences/${id}/revise`, { notes: readyNotes })), layout: seq.layout });
                })
              }
              submitLabel={working ? '작업 중…' : '수정 요청 후 다시 합치기'}
              busy={working || busy}
            />
          </div>
          <div className="work-side card">
            <h3>작업 기록</h3>
            <JobLog jobId={seq.jobId} />
          </div>
        </div>
      ) : (
        seq.jobId && (
          <div className="card">
            <h3>작업 기록</h3>
            <JobLog jobId={seq.jobId} />
          </div>
        )
      )}
    </div>
  );
}
