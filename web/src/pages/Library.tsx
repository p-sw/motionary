import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, useResource } from '../api.ts';
import { AgentSelect, ErrorNote, Field, JobLogModal, Markdown, Modal, StatusBadge, useAsync, useDefaultAgent } from '../components/common.tsx';
import { JobProgressView } from '../components/JobProgress.tsx';
import { fmtTime } from '../../../shared/timeline.ts';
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
              <SourceCard key={s.id} s={s} onLog={() => s.jobId && setLogId(s.jobId)} onFilter={() => setSrc(src === s.id ? '' : s.id)} active={src === s.id} />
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
    </div>
  );
}

function AnalyzeForm() {
  const def = useDefaultAgent();
  const [url, setUrl] = useState('');
  const [agent, setAgent] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useAsync();
  useEffect(() => {
    if (def && !agent) setAgent(def);
  }, [def, agent]);
  const submit = () =>
    run(async () => {
      const fd = new FormData();
      if (file) fd.append('file', file);
      else fd.append('url', url.trim());
      fd.append('agent', agent);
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
        <button className="btn primary" disabled={busy || (!url.trim() && !file)} onClick={submit}>
          분석해서 기법 만들기
        </button>
      </div>
      <ErrorNote text={error} />
    </div>
  );
}

function SourceCard({ s, onLog, onFilter, active }: { s: VideoSource; onLog: () => void; onFilter: () => void; active: boolean }) {
  const { run, error } = useAsync();
  const working = !['done', 'error'].includes(s.status);
  return (
    <div className={`card source ${active ? 'active' : ''} ${working ? 'in-progress' : ''}`}>
      <div className="row gap">
        <div className="grow">
          <div className="title">{s.title}</div>
          <div className="muted small">
            {s.duration ? `${fmtTime(s.duration, false)} · ` : ''}
            {s.scenes.length ? `장면 ${s.scenes.length}개 · ` : ''}
            {s.techniqueIds.length ? `기법 ${s.techniqueIds.length}개 · ` : ''}
            <span className={working ? 'working' : ''}>{sourceStatus[s.status]}</span>
          </div>
          {s.status === 'error' && <div className="error-note small">{s.error}</div>}
        </div>
      </div>
      {working && s.jobId && <JobProgressView jobId={s.jobId} onOpenLog={onLog} />}
      <div className="row gap small-gap">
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
