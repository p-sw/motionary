import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, useDebounced, useResource } from '../api.ts';
import { AgentSelect, ErrorNote, Field, JobLog, StatusBadge, useAsync } from '../components/common.tsx';
import SegmentRows from '../components/SegmentRows.tsx';
import VideoEditor from '../components/VideoEditor.tsx';
import NarrationPanel from '../components/NarrationPanel.tsx';
import { fmtTime } from '../../../shared/timeline.ts';
import { splitScript } from '../../../shared/narration.ts';
import { clipSegments, segmentsScript, segmentTimes } from '../../../shared/segments.ts';
import type { Clip, ClipSegment, ClipSettings, TimeNote } from '../../../shared/types.ts';

interface Style {
  slug: string;
  en: string;
  cn?: string;
  category: string;
}

export default function ClipEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: clip, error: loadError, setData } = useResource<Clip>(`/clips/${id}`, ['clips']);
  const [tab, setTab] = useState<'log' | 'brief' | 'versions' | 'live'>('log');
  const [viewN, setViewN] = useState<number | null>(null);
  const [notes, setNotes] = useState<TimeNote[]>([]);
  const lastVersions = useRef(-1);
  /** Saves the rows as typed right now (the setup saves them a moment after typing). */
  const saveRows = useRef<(() => Promise<void>) | null>(null);
  const { busy, error, run } = useAsync();

  // Load the draft notes once, and again whenever a new version lands (sent notes are cleared).
  useEffect(() => {
    if (!clip) return;
    if (clip.versions.length !== lastVersions.current) {
      lastVersions.current = clip.versions.length;
      setNotes(clip.draftNotes);
      setViewN(null);
    }
  }, [clip]);

  const saveNotes = useDebounced((n: TimeNote[]) => api('PUT', `/clips/${id}`, { draftNotes: n }).catch(() => {}), 600);
  const onNotes = (n: TimeNote[]) => {
    setNotes(n);
    saveNotes(n);
  };
  const patch = useCallback(
    async (p: Partial<Clip>) => {
      const c = await api<Clip>('PUT', `/clips/${id}`, p);
      setData(c);
    },
    [id, setData],
  );

  if (loadError) return <div className="page empty">{loadError}</div>;
  if (!clip) return <div className="page muted">불러오는 중…</div>;

  const working = clip.status === 'queued' || clip.status === 'working';
  const latest = clip.versions.at(-1);
  const view = clip.versions.find((v) => v.n === viewN) ?? latest;
  const isLatest = !!view && view.n === latest?.n;

  const generate = () =>
    run(async () => {
      await saveRows.current?.();
      setData(await api('POST', `/clips/${id}/generate`));
      setTab('log');
    });
  const remix = () =>
    run(async () => {
      await saveRows.current?.();
      setData(await api('POST', `/clips/${id}/remix`));
      setTab('log');
    });
  const revise = (ready: TimeNote[]) =>
    run(async () => {
      await saveRows.current?.();
      await api('PUT', `/clips/${id}`, { draftNotes: notes });
      setData(await api('POST', `/clips/${id}/revise`, { notes: ready }));
      setTab('log');
    });

  return (
    <div className="page editor-page">
      <div className="editor-head">
        <Link to="/create" className="btn ghost small">
          ← 목록
        </Link>
        <TitleInput value={clip.title} onSave={(title) => patch({ title })} />
        <StatusBadge status={clip.status} />
        <span className="grow" />
        {clip.versions.length > 0 && (
          <select value={view?.n} onChange={(e) => setViewN(Number(e.target.value))} title="버전">
            {clip.versions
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
        <AgentSelect value={clip.agent} onChange={(agent) => patch({ agent })} />
        {latest && (
          <a className="btn ghost small" href={`/api/clips/${id}/video/${view!.n}`} download={`${clip.title}-v${view!.n}.mp4`}>
            내려받기
          </a>
        )}
        <button
          className="btn ghost small danger"
          disabled={working}
          onClick={() => confirm('이 클립과 모든 버전을 지울까요?') && run(async () => (await api('DELETE', `/clips/${id}`), nav('/create')))}
        >
          삭제
        </button>
      </div>
      <ErrorNote text={error} />
      {clip.error && !working && <ErrorNote text={`마지막 작업 실패: ${clip.error}`} />}

      {!latest ? (
        <div className="setup-layout">
          <div className="card">
            <ClipSetup clip={clip} onPatch={patch} onClip={setData} disabled={working} saveRef={saveRows} />
            <div className="row gap end">
              <span className="muted small">영상 하나에 보통 30~60분 걸리고, 선택한 CLI 구독의 사용량을 씁니다.</span>
              <button className="btn primary big" disabled={working || busy} onClick={generate}>
                {working ? '만드는 중…' : '영상 만들기'}
              </button>
            </div>
          </div>
          {clip.jobId && (
            <div className="card">
              <h3>작업 기록</h3>
              <JobLog jobId={clip.jobId} />
            </div>
          )}
        </div>
      ) : (
        <div className="work-layout">
          <div className="work-main">
            <VideoEditor
              key={view!.n}
              src={`/api/clips/${id}/video/${view!.n}`}
              duration={view!.duration}
              fps={clip.settings.fps}
              techniqueChange
              segments={view!.segments.map((s) => ({ ...s, sub: s.techniques?.join(', ') }))}
              notes={isLatest ? notes : view!.notes}
              readOnly={!isLatest || working}
              onNotesChange={isLatest ? onNotes : () => {}}
              onSubmit={revise}
              submitLabel={working ? '작업 중…' : '수정사항 적용'}
              busy={working || busy}
              onTime={tab === 'live' ? (t) => window.dispatchEvent(new CustomEvent('motionary-time', { detail: t })) : undefined}
            />
          </div>
          <div className="work-side card">
            <div className="tabs">
              <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>
                작업 기록
              </button>
              <button className={tab === 'brief' ? 'on' : ''} onClick={() => setTab('brief')}>
                대본·설정
              </button>
              <button className={tab === 'versions' ? 'on' : ''} onClick={() => setTab('versions')}>
                버전
              </button>
              <button className={tab === 'live' ? 'on' : ''} onClick={() => setTab('live')}>
                코드 미리보기
              </button>
            </div>
            {tab === 'log' && <JobLog jobId={clip.jobId} />}
            {tab === 'brief' && (
              <div>
                <ClipSetup clip={clip} onPatch={patch} onClip={setData} disabled={working} saveRef={saveRows} compact />
                <div className="row gap end">
                  <span className="muted small">효과음이나 목소리만 바꿨다면 AI 없이 몇 초 만에 새 버전을 만들 수 있어요.</span>
                  <button className="btn" disabled={working || busy} onClick={remix}>
                    소리만 새 버전에 반영
                  </button>
                </div>
                <div className="row gap end">
                  <span className="muted small">대본·기법을 크게 바꿨다면 처음부터 다시 만드세요. 작은 수정은 수정 노트가 빠릅니다.</span>
                  <button className="btn" disabled={working || busy} onClick={() => confirm('처음부터 새로 만들까요? (지금 버전들은 남아 있어요)') && generate()}>
                    처음부터 다시 만들기
                  </button>
                </div>
              </div>
            )}
            {tab === 'versions' && (
              <div className="versions">
                {clip.versions
                  .slice()
                  .reverse()
                  .map((v) => (
                    <div key={v.n} className={`version ${v.n === view?.n ? 'sel' : ''}`} onClick={() => setViewN(v.n)}>
                      <div className="row gap">
                        <b>버전 {v.n}</b>
                        <span className="muted small">
                          {fmtTime(v.duration, false)} · {new Date(v.createdAt).toLocaleString()}
                        </span>
                      </div>
                      {v.notes.length ? (
                        <ol className="small">
                          {v.notes.map((n) => (
                            <li key={n.id}>
                              <span className="muted">[{fmtTime(n.start)}]</span> {n.text}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <div className="muted small">처음 만든 버전</div>
                      )}
                    </div>
                  ))}
              </div>
            )}
            {tab === 'live' && <LivePreview clipId={clip.id} aspect={clip.settings.aspect} />}
          </div>
        </div>
      )}
    </div>
  );
}

function TitleInput({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input className="title-input" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function ClipSetup({
  clip,
  onPatch,
  onClip,
  disabled,
  compact,
  saveRef,
}: {
  clip: Clip;
  onPatch: (p: Partial<Clip>) => Promise<void>;
  onClip: (c: Clip) => void;
  disabled?: boolean;
  compact?: boolean;
  saveRef?: React.MutableRefObject<(() => Promise<void>) | null>;
}) {
  const { data: styles } = useResource<Style[]>('/opuscar/styles', ['settings']);
  const [segs, setSegsState] = useState<ClipSegment[]>(() => clipSegments(clip));
  const segsRef = useRef(segs);
  const [settings, setSettings] = useState<ClipSettings>(clip.settings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [rowError, setRowError] = useState<string | null>(null);
  useEffect(() => {
    const s = clipSegments(clip);
    segsRef.current = s;
    setSegsState(s);
    setSettings(clip.settings);
    // Only when switching clips; local edits win while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);
  const saveSegs = useDebounced((s: ClipSegment[]) => onPatch({ segments: s }).catch((e) => setRowError(e.message)), 700);
  const setSegs = (next: ClipSegment[] | ((cur: ClipSegment[]) => ClipSegment[])) => {
    const v = typeof next === 'function' ? next(segsRef.current) : next;
    segsRef.current = v;
    setSegsState(v);
    saveSegs(v);
  };
  const flush = async (s: ClipSegment[]) => {
    await api('PUT', `/clips/${clip.id}`, { segments: s });
  };
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = () => api('PUT', `/clips/${clip.id}`, { segments: segsRef.current, settings: settingsRef.current });
    return () => {
      saveRef.current = null;
    };
  });
  const saveSettings = useDebounced((s: ClipSettings) => onPatch({ settings: s }), 500);
  const setS = (p: Partial<ClipSettings>) => {
    const next = { ...settings, ...p };
    setSettings(next);
    saveSettings(next);
  };
  const script = useMemo(() => segmentsScript(segs), [segs]);
  // Row times from the recorded narration, while it still matches the rows.
  const times = useMemo(() => {
    const n = clip.narration;
    if (!n) return null;
    const lines = splitScript(script);
    if (lines.length !== n.lines.length || lines.some((l, i) => l.text !== n.lines[i].text)) return null;
    return segmentTimes(segs, n.lines);
  }, [clip.narration, script, segs]);
  const loose = clip.photos.filter((p) => !segs.some((g) => g.photos.includes(p.file)));

  return (
    <div className={`setup ${compact ? 'compact' : ''}`}>
      <div className="setup-rows">
        <div className="row gap">
          <b className="nowrap">장면</b>
          <span className="muted small">한 줄이 영상의 한 장면이에요. 사진은 클릭해서 고르거나, 복사한 이미지를 붙여넣거나(Ctrl/⌘+V), 끌어다 놓으세요.</span>
        </div>
        <SegmentRows clip={clip} segments={segs} onChange={setSegs} flush={flush} onClip={onClip} times={times} disabled={disabled} onError={setRowError} />
        <ErrorNote text={rowError} />
        {loose.length > 0 && (
          <div className="muted small">
            장면에 넣지 않은 사진 {loose.length}장도 AI에게 함께 전달돼요.{' '}
            {!disabled && (
              <button className="linklike" onClick={() => setSegs((cur) => cur.map((g, i) => (i === 0 ? { ...g, photos: [...g.photos, ...loose.map((p) => p.file)] } : g)))}>
                1번 장면에 넣기
              </button>
            )}
          </div>
        )}
      </div>
      <div className="setup-col">
        <NarrationPanel clip={clip} script={script} narrator={settings.narrator ?? ''} onNarrator={(v) => setS({ narrator: v })} disabled={disabled} onClip={onClip} />
      </div>
      <div className="setup-col">
        <div className="settings-grid">
          <Field label="화면 비율">
            <select value={settings.aspect} disabled={disabled} onChange={(e) => setS({ aspect: e.target.value as any })}>
              <option value="16:9">16:9 가로 (1920×1080)</option>
              <option value="9:16">9:16 세로 (1080×1920)</option>
              <option value="1:1">1:1 정사각 (1080×1080)</option>
              <option value="4:5">4:5 피드 (1080×1350)</option>
            </select>
          </Field>
          <Field label="프레임 (fps)">
            <select value={settings.fps} disabled={disabled} onChange={(e) => setS({ fps: Number(e.target.value) })}>
              {[24, 25, 30, 60].map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </Field>
          <Field label="언어">
            <input value={settings.language} disabled={disabled} onChange={(e) => setS({ language: e.target.value })} />
          </Field>
        </div>
        <div className="row gap wrap checks">
          <label>
            <input type="checkbox" checked={settings.voice} disabled={disabled} onChange={(e) => setS({ voice: e.target.checked })} /> 내레이션 소리 넣기
          </label>
          <label>
            <input type="checkbox" checked={settings.subtitles} disabled={disabled} onChange={(e) => setS({ subtitles: e.target.checked })} /> 자막
          </label>
          <label>
            <input type="checkbox" checked={settings.music} disabled={disabled} onChange={(e) => setS({ music: e.target.checked })} /> 음악
          </label>
        </div>
        <Field label="바탕 스타일 (lemo-opuscar)" hint="선택하면 그 스타일의 STYLE.md 위에 추출한 기법을 얹어요">
          <select value={clip.baseStyle ?? ''} disabled={disabled} onChange={(e) => onPatch({ baseStyle: e.target.value || null })}>
            <option value="">없음 (기법만으로)</option>
            {(styles ?? []).map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.category} · {s.en}
                {s.cn ? ` ${s.cn}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="추가 연출 지시">
          <textarea rows={3} value={settings.direction} disabled={disabled} placeholder="예: 따뜻한 톤, 마지막에 로고 크게" onChange={(e) => setS({ direction: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}

/** The clip's render(t) page itself, scrubbed in step with the player. */
function LivePreview({ clipId, aspect }: { clipId: string; aspect: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState('불러오는 중…');
  const [nonce, setNonce] = useState(0);
  const [w, h] = aspect === '9:16' ? [1080, 1920] : aspect === '1:1' ? [1080, 1080] : aspect === '4:5' ? [1080, 1350] : [1920, 1080];
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.2);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / w));
    ro.observe(el);
    return () => ro.disconnect();
  }, [w]);
  useEffect(() => {
    const on = (e: Event) => {
      const win = frame.current?.contentWindow as any;
      try {
        if (win?.READY && typeof win.render === 'function') win.render((e as CustomEvent).detail);
      } catch {}
    };
    window.addEventListener('motionary-time', on);
    return () => window.removeEventListener('motionary-time', on);
  }, []);
  return (
    <div>
      <p className="muted small">AI가 만든 index.html을 그대로 띄워, 플레이어 시간에 맞춰 render(t)를 호출해요. 소리와 후처리(그레인 등)는 빠집니다.</p>
      <div className="live" ref={box} style={{ aspectRatio: `${w} / ${h}` }}>
        <iframe
          key={nonce}
          ref={frame}
          src={`/@clip/${clipId}/index.html?w=${w}&h=${h}`}
          style={{ width: w, height: h, transform: `scale(${scale})` }}
          onLoad={() => {
            const win = frame.current?.contentWindow as any;
            setStatus(win?.render ? `DUR ${win.DUR ?? '?'}초` : 'render(t)를 찾지 못했어요');
          }}
          title="코드 미리보기"
        />
      </div>
      <div className="row gap">
        <span className="muted small">{status}</span>
        <span className="grow" />
        <button className="btn small ghost" onClick={() => setNonce(nonce + 1)}>
          새로 고침
        </button>
        <a className="btn small ghost" href={`/@clip/${clipId}/index.html`} target="_blank" rel="noreferrer">
          새 창
        </a>
      </div>
    </div>
  );
}
