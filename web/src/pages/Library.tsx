import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, useResource } from '../api.ts';
import { AgentSelect, ErrorNote, Field, JobLogModal, Markdown, Modal, StatusBadge, useAsync, useDefaultAgent } from '../components/common.tsx';
import { JobProgressView } from '../components/JobProgress.tsx';
import { fmtTime, parseTime } from '../../../shared/timeline.ts';
import { TECHNIQUE_CATEGORIES, type Technique, type VideoSource } from '../../../shared/types.ts';

export const categoryLabel: Record<string, string> = {
  transition: '전환',
  typography: '타이포그래피',
  camera: '카메라',
  motion: '모션',
  composition: '구도',
  color: '색',
  effect: '효과',
  pacing: '편집 리듬',
  audio: '사운드',
  other: '기타',
};

const sourceStatus: Record<VideoSource['status'], string> = {
  queued: '대기 중',
  downloading: '내려받는 중',
  detecting: '장면 나누는 중',
  analyzing: 'AI 분석 중',
  done: '완료',
  error: '실패',
};

export default function Library() {
  const { techId } = useParams();
  const nav = useNavigate();
  const techs = useResource<Technique[]>('/techniques', ['techniques']);
  const sources = useResource<VideoSource[]>('/sources', ['sources']);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [src, setSrc] = useState('');
  const [logId, setLogId] = useState<string | null>(null);
  const [rangeOf, setRangeOf] = useState<string | null>(null);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (techs.data ?? []).filter(
      (t) =>
        (!cat || t.category === cat) &&
        (!src || t.source?.sourceId === src) &&
        (!s || [t.name, t.summary, t.tags.join(' '), t.source?.title ?? ''].join(' ').toLowerCase().includes(s)),
    );
  }, [techs.data, q, cat, src]);

  const createManual = async () => {
    const t = await api<Technique>('POST', '/techniques', { name: '새 기법', category: 'other' });
    nav(`/library/${t.id}`);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>기법 라이브러리</h1>
          <p className="muted">유튜브 영상을 분석해 장면마다 쓰인 영상 기법을 스킬로 만들고, 여기서 관리해요.</p>
        </div>
      </div>

      <AnalyzeForm />

      {(sources.data?.length ?? 0) > 0 && (
        <section className="section">
          <h2>분석한 영상</h2>
          <div className="sources">
            {sources.data!.map((s) => (
              <SourceCard
                key={s.id}
                s={s}
                onLog={() => s.jobId && setLogId(s.jobId)}
                onFilter={() => setSrc(src === s.id ? '' : s.id)}
                onRange={() => setRangeOf(s.id)}
                active={src === s.id}
              />
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <div className="row wrap gap">
          <h2 className="grow">기법 {techs.data && <span className="muted">({list.length}/{techs.data.length})</span>}</h2>
          <input className="search" placeholder="이름, 태그, 설명 검색" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">모든 분류</option>
            {TECHNIQUE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel[c]}
              </option>
            ))}
          </select>
          {src && (
            <button className="btn small" onClick={() => setSrc('')}>
              영상 필터 해제
            </button>
          )}
          <button className="btn" onClick={createManual}>
            + 직접 추가
          </button>
        </div>
        {techs.data && !techs.data.length && <div className="empty">아직 기법이 없어요. 위에서 유튜브 링크를 분석해 보세요.</div>}
        <div className="grid">
          {list.map((t) => (
            <TechniqueCard key={t.id} t={t} onOpen={() => nav(`/library/${t.id}`)} />
          ))}
        </div>
      </section>

      {techId && <TechniqueModal id={techId} onClose={() => nav('/library')} />}
      {logId && <JobLogModal jobId={logId} onClose={() => setLogId(null)} />}
      {rangeOf && !techId && (
        <RangeResultModal
          sourceId={rangeOf}
          onClose={() => setRangeOf(null)}
          onLog={setLogId}
          onOpen={(id) => nav(`/library/${id}`)}
        />
      )}
    </div>
  );
}

function AnalyzeForm() {
  const def = useDefaultAgent();
  const [url, setUrl] = useState('');
  const [agent, setAgent] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [useRange, setUseRange] = useState(false);
  const [rStart, setRStart] = useState('');
  const [rDur, setRDur] = useState('30');
  const [rInt, setRInt] = useState('2');
  const { busy, error, run } = useAsync();
  useEffect(() => {
    if (def && !agent) setAgent(def);
  }, [def, agent]);
  // A link with ?t=179 (or 2m59s) fills in the start time.
  useEffect(() => {
    const t = urlStartTime(url);
    if (t != null && !rStart) setRStart(fmtTime(t, false));
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  const range = useRange ? rangePreview(rStart, rDur, rInt) : null;
  const submit = () =>
    run(async () => {
      if (range && !range.ok) throw new Error(range.text);
      const fd = new FormData();
      if (file) fd.append('file', file);
      else fd.append('url', url.trim());
      fd.append('agent', agent);
      if (useRange) {
        fd.append('rangeStart', rStart.trim());
        fd.append('rangeDuration', rDur.trim());
        fd.append('rangeInterval', rInt.trim());
      }
      await api('POST', '/sources', fd);
      setUrl('');
      setFile(null);
    });
  return (
    <div className="card analyze">
      <div className="row gap wrap">
        <input
          className="grow big"
          placeholder="유튜브 영상 링크 (https://www.youtube.com/watch?v=...)"
          value={file ? file.name : url}
          disabled={!!file}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (url.trim() || file) && submit()}
        />
        <label className="btn ghost">
          파일 선택
          <input type="file" accept="video/*" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        {file && (
          <button className="btn ghost small" onClick={() => setFile(null)}>
            파일 취소
          </button>
        )}
        <AgentSelect value={agent} onChange={setAgent} />
        <button className="btn primary" disabled={busy || (!url.trim() && !file) || (range != null && !range.ok)} onClick={submit}>
          {useRange ? '구간 효과 뽑기' : '분석해서 기법 만들기'}
        </button>
      </div>
      <div className="row gap wrap range-row">
        <label className="row small-gap">
          <input type="checkbox" checked={useRange} onChange={(e) => setUseRange(e.target.checked)} />
          일부 구간만 몇 초 간격으로 분석
        </label>
        {useRange && (
          <>
            <label className="row small-gap">
              시작
              <input className="time" placeholder="2:59" value={rStart} onChange={(e) => setRStart(e.target.value)} />
            </label>
            <label className="row small-gap">
              길이
              <input className="time" placeholder="30" value={rDur} onChange={(e) => setRDur(e.target.value)} />
              초
            </label>
            <label className="row small-gap">
              간격
              <select value={rInt} onChange={(e) => setRInt(e.target.value)}>
                {['1', '1.5', '2', '2.5', '3', '4', '5'].map((v) => (
                  <option key={v} value={v}>
                    {v}초
                  </option>
                ))}
              </select>
            </label>
            {range && <span className={range.ok ? 'muted small' : 'error-note small'}>{range.text}</span>}
          </>
        )}
      </div>
      <ErrorNote text={error} />
    </div>
  );
}

function SourceCard({ s, onLog, onFilter, onRange, active }: { s: VideoSource; onLog: () => void; onFilter: () => void; onRange: () => void; active: boolean }) {
  const { run, error } = useAsync();
  const working = !['done', 'error'].includes(s.status);
  return (
    <div className={`card source ${active ? 'active' : ''} ${working ? 'in-progress' : ''}`}>
      <div className="row gap">
        <div className="grow">
          <div className="title">{s.title}</div>
          <div className="muted small">
            {s.duration ? `${fmtTime(s.duration, false)} · ` : ''}
            {s.range ? `${s.range.interval}초 간격 · ` : ''}
            {s.scenes.length ? `${s.range ? '구간' : '장면'} ${s.scenes.length}개 · ` : ''}
            {s.techniqueIds.length ? `기법 ${s.techniqueIds.length}개 · ` : ''}
            <span className={working ? 'working' : ''}>{sourceStatus[s.status]}</span>
          </div>
          {s.status === 'error' && <div className="error-note small">{s.error}</div>}
        </div>
      </div>
      {working && s.jobId && <JobProgressView jobId={s.jobId} onOpenLog={onLog} />}
      <div className="row gap small-gap">
        {s.range && s.techniqueIds.length > 0 && (
          <button className="btn small primary" onClick={onRange}>
            구간별 결과
          </button>
        )}
        {s.techniqueIds.length > 0 && (
          <button className="btn small" onClick={onFilter}>
            {active ? '전체 보기' : '이 영상의 기법'}
          </button>
        )}
        {s.jobId && !working && (
          <button className="btn small ghost" onClick={onLog}>
            기록
          </button>
        )}
        {s.status === 'error' && (
          <button className="btn small" onClick={() => run(() => api('POST', `/sources/${s.id}/retry`, {}))}>
            다시 시도
          </button>
        )}
        {s.url && (
          <a className="btn small ghost" href={s.url} target="_blank" rel="noreferrer">
            원본
          </a>
        )}
        {!working && (
          <button
            className="btn small ghost danger"
            onClick={() => {
              const withTech = s.techniqueIds.length > 0 && confirm('이 영상에서 만든 기법도 함께 지울까요?\n확인: 함께 삭제 / 취소: 영상 기록만 삭제');
              if (confirm('분석한 영상 기록을 지울까요?')) run(() => api('DELETE', `/sources/${s.id}${withTech ? '?techniques=1' : ''}`));
            }}
          >
            삭제
          </button>
        )}
      </div>
      <ErrorNote text={error} />
    </div>
  );
}

function TechniqueCard({ t, onOpen }: { t: Technique; onOpen: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <div className="card tech" onClick={onOpen} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="thumb">
        {hover && t.hasPreview ? (
          <video src={`/api/techniques/${t.id}/preview`} autoPlay muted loop playsInline />
        ) : t.hasThumb ? (
          <img src={`/api/techniques/${t.id}/thumb?u=${encodeURIComponent(t.updatedAt)}`} alt="" loading="lazy" />
        ) : (
          <div className="thumb-empty">{categoryLabel[t.category]}</div>
        )}
        <span className="chip">{categoryLabel[t.category]}</span>
      </div>
      <div className="tech-body">
        <div className="title">{t.name}</div>
        <div className="muted small clamp2">{t.summary}</div>
        <div className="tags">
          {t.tags.slice(0, 4).map((g) => (
            <span key={g} className="tag">
              #{g}
            </span>
          ))}
        </div>
        {t.source && (
          <div className="muted tiny clamp1">
            {t.source.title} · {fmtTime(t.source.start)}
          </div>
        )}
      </div>
    </div>
  );
}

function TechniqueModal({ id, onClose }: { id: string; onClose: () => void }) {
  const nav = useNavigate();
  const { data, error: loadError } = useResource<Technique>(`/techniques/${id}`, []);
  const [draft, setDraft] = useState<Technique | null>(null);
  const [tab, setTab] = useState<'preview' | 'edit'>('preview');
  const { busy, error, run } = useAsync();
  useEffect(() => {
    if (data) setDraft(data);
  }, [data]);
  if (loadError) return <Modal title="기법" onClose={onClose}>{loadError}</Modal>;
  if (!draft) return null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(data);
  const set = (patch: Partial<Technique>) => setDraft({ ...draft, ...patch });
  const save = () => run(async () => setDraft(await api('PUT', `/techniques/${id}`, draft)));
  const close = () => {
    if (dirty && !confirm('저장하지 않은 변경이 있어요. 닫을까요?')) return;
    onClose();
  };
  return (
    <Modal title={draft.name} onClose={close} wide>
      <div className="tech-detail">
        <div className="tech-side">
          {draft.hasPreview ? (
            <video src={`/api/techniques/${id}/preview`} controls muted loop autoPlay playsInline className="tech-video" />
          ) : draft.hasThumb ? (
            <img src={`/api/techniques/${id}/thumb`} className="tech-video" alt="" />
          ) : (
            <div className="thumb-empty tall">미리보기 없음</div>
          )}
          <label className="btn small ghost">
            대표 이미지 바꾸기
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const fd = new FormData();
                fd.append('file', f);
                run(async () => setDraft({ ...draft, ...(await api<Technique>('POST', `/techniques/${id}/thumb`, fd)) }));
              }}
            />
          </label>
          {draft.source && (
            <div className="small muted">
              출처: {draft.source.url ? <a href={`${draft.source.url}${draft.source.url.includes('?') ? '&' : '?'}t=${Math.floor(draft.source.start)}`} target="_blank" rel="noreferrer">{draft.source.title}</a> : draft.source.title}
              <br />
              장면 {draft.source.sceneIndex + 1} · {fmtTime(draft.source.start)}–{fmtTime(draft.source.end)}
              <img className="strip" src={`/api/sources/${draft.source.sourceId}/strip/${draft.source.sceneIndex}`} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />
            </div>
          )}
          <Field label="이름">
            <input value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="분류">
            <select value={draft.category} onChange={(e) => set({ category: e.target.value as any })}>
              {TECHNIQUE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {categoryLabel[c]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="요약">
            <textarea rows={3} value={draft.summary} onChange={(e) => set({ summary: e.target.value })} />
          </Field>
          <Field label="태그" hint="쉼표로 구분">
            <input value={draft.tags.join(', ')} onChange={(e) => set({ tags: e.target.value.split(',').map((x) => x.trim()) })} />
          </Field>
          <Field label="가까운 lemo-opuscar 스타일" hint="예: swiss-motion, watercolor">
            <input value={draft.opuscarStyle ?? ''} onChange={(e) => set({ opuscarStyle: e.target.value })} />
          </Field>
        </div>
        <div className="tech-main">
          <div className="tabs">
            <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>
              스킬 보기
            </button>
            <button className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>
              스킬 편집 (Markdown)
            </button>
          </div>
          {tab === 'preview' ? <Markdown text={draft.skill} /> : <textarea className="skill-editor" value={draft.skill} onChange={(e) => set({ skill: e.target.value })} spellCheck={false} />}
        </div>
      </div>
      <ErrorNote text={error} />
      <div className="modal-actions">
        <button
          className="btn ghost danger"
          onClick={() => {
            if (confirm(`"${draft.name}" 기법을 지울까요? 이 기법을 쓰는 클립에서도 빠집니다.`)) run(async () => (await api('DELETE', `/techniques/${id}`), onClose()));
          }}
        >
          삭제
        </button>
        <button className="btn ghost" onClick={() => run(async () => nav(`/library/${(await api<Technique>('POST', `/techniques/${id}/duplicate`)).id}`))}>
          복제
        </button>
        <a className="btn ghost" href={`/api/techniques/${id}/skill.md`}>
          .md 내려받기
        </a>
        <span className="grow" />
        <button className="btn primary" disabled={!dirty || busy} onClick={save}>
          {dirty ? '저장' : '저장됨'}
        </button>
      </div>
    </Modal>
  );
}

/** Start time from a YouTube link's t= / start= parameter (179, 179s, 2m59s, 1h2m3s). */
export function urlStartTime(url: string): number | null {
  let v: string | null = null;
  try {
    const u = new URL(url.trim());
    v = u.searchParams.get('t') ?? u.searchParams.get('start');
    if (!v && u.hash.startsWith('#t=')) v = u.hash.slice(3);
  } catch {
    return null;
  }
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return (+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60 + +(m[3] ?? 0);
}

/** "2:59~3:29 · 2초씩 15구간", or what is wrong with the input. */
function rangePreview(start: string, dur: string, interval: string): { ok: boolean; text: string } {
  const a = parseTime(start);
  const d = parseTime(dur);
  const i = Number(interval);
  if (!start.trim() || !Number.isFinite(a) || a < 0) return { ok: false, text: '시작 시간을 mm:ss로 적어 주세요 (예: 2:59)' };
  if (!Number.isFinite(d) || d <= 0) return { ok: false, text: '길이를 초로 적어 주세요 (예: 30)' };
  if (d > 600) return { ok: false, text: '길이는 10분까지 넣을 수 있어요' };
  const n = Math.ceil(d / i - 1e-9);
  if (n > 60) return { ok: false, text: `구간이 ${n}개라 너무 많아요 (최대 60개)` };
  return { ok: true, text: `${fmtTime(a, false)}~${fmtTime(a + d, false)} · ${i}초씩 약 ${n}구간` };
}

const demoLabel: Record<string, string> = { queued: '대기 중', working: '만드는 중', ready: '완료', error: '실패' };

function RangeResultModal({ sourceId, onClose, onLog, onOpen }: { sourceId: string; onClose: () => void; onLog: (jobId: string) => void; onOpen: (id: string) => void }) {
  const { data: src } = useResource<VideoSource>(`/sources/${sourceId}`, ['sources']);
  const techs = useResource<Technique[]>('/techniques', ['techniques']);
  const mine = useMemo(() => (techs.data ?? []).filter((t) => t.source?.sourceId === sourceId), [techs.data, sourceId]);
  const common = mine.find((t) => t.id === src?.commonTechniqueId || t.role === 'common');
  const rows = useMemo(
    () => (src?.scenes ?? []).map((sc) => ({ scene: sc, techs: mine.filter((t) => t.role !== 'common' && t.source?.sceneIndex === sc.index) })),
    [src, mine],
  );
  return (
    <Modal title={src ? `구간별 효과: ${src.title}` : '구간별 효과'} onClose={onClose} wide>
      {!src ? (
        <div className="muted">불러오는 중…</div>
      ) : (
        <div className="range-result">
          {src.summary && <p className="muted small">{src.summary}</p>}
          <p className="muted small">
            설명을 고치면 그 내용이 기법 스킬보다 우선해요. "적용결과 미리보기"는 AI가 그 설명대로 짧은 예시 영상을 만들어 보여줘요{common ? ' (공통 스타일도 함께 적용)' : ''}.
          </p>
          {common && <RangeRow label="공통" t={common} onLog={onLog} onOpen={onOpen} />}
          {rows.map(({ scene, techs: ts }) =>
            ts.length ? (
              ts.map((t) => <RangeRow key={t.id} label={`${fmtTime(scene.start, false)} ~ ${fmtTime(scene.end, false)}`} t={t} onLog={onLog} onOpen={onOpen} />)
            ) : (
              <div key={scene.index} className="range-item">
                <div className="range-label">{`${fmtTime(scene.start, false)} ~ ${fmtTime(scene.end, false)}`}</div>
                <div className="muted small">{scene.description || '이 구간에서 뽑은 효과가 없어요'}</div>
              </div>
            ),
          )}
        </div>
      )}
    </Modal>
  );
}

function RangeRow({ label, t, onLog, onOpen }: { label: string; t: Technique; onLog: (jobId: string) => void; onOpen: (id: string) => void }) {
  const [text, setText] = useState(t.summary);
  const [hover, setHover] = useState(false);
  const save = useAsync();
  const demo = useAsync();
  useEffect(() => setText(t.summary), [t.summary]);
  const dirty = text !== t.summary;
  const d = t.demo;
  const working = d && (d.status === 'queued' || d.status === 'working');
  const stale = d?.status === 'ready' && d.summary != null && d.summary !== t.summary;
  const persist = () => (dirty ? api('PUT', `/techniques/${t.id}`, { summary: text }) : Promise.resolve());
  return (
    <div className="range-item">
      <div className="range-label">
        <div>{label}</div>
        <div className="muted tiny clamp2">{t.name}</div>
      </div>
      <div className="range-media" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} title="원본 구간">
        {hover && t.hasPreview ? (
          <video src={`/api/techniques/${t.id}/preview`} autoPlay muted loop playsInline />
        ) : t.hasThumb ? (
          <img src={`/api/techniques/${t.id}/thumb?u=${encodeURIComponent(t.updatedAt)}`} alt="" loading="lazy" />
        ) : (
          <div className="thumb-empty">{categoryLabel[t.category]}</div>
        )}
      </div>
      <div className="range-text">
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => dirty && save.run(persist)} />
        <div className="row small-gap">
          {dirty && <span className="muted tiny">저장 안 됨</span>}
          {t.summaryEdited && !dirty && <span className="muted tiny">직접 고친 설명</span>}
          <button className="btn ghost small" onClick={() => onOpen(t.id)}>
            스킬 보기
          </button>
        </div>
        <ErrorNote text={save.error} />
      </div>
      <div className="range-demo">
        {d?.status === 'ready' && !working && <video src={`/api/techniques/${t.id}/demo.mp4?u=${encodeURIComponent(d.updatedAt)}`} controls loop playsInline muted />}
        {working && d?.jobId && <JobProgressView jobId={d.jobId} onOpenLog={() => onLog(d.jobId!)} />}
        {d?.status === 'error' && <div className="error-note small clamp2">{d.error}</div>}
        <button
          className={`btn small ${d?.status === 'ready' && !stale ? '' : 'accent'}`}
          disabled={!!working || demo.busy}
          onClick={() =>
            demo.run(async () => {
              await persist();
              await api('POST', `/techniques/${t.id}/demo`, {});
            })
          }
        >
          {working ? `미리보기 ${demoLabel[d!.status]}` : d?.status === 'ready' ? (stale || dirty ? '바뀐 설명으로 다시 만들기' : '다시 만들기') : '적용결과 미리보기'}
        </button>
        {d?.status === 'error' && d.jobId && (
          <button className="btn ghost small" onClick={() => onLog(d.jobId!)}>
            기록
          </button>
        )}
        <ErrorNote text={demo.error} />
      </div>
    </div>
  );
}
