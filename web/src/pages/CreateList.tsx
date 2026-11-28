import { useNavigate } from 'react-router-dom';
import { api, useResource } from '../api.ts';
import { StatusBadge } from '../components/common.tsx';
import { fmtTime } from '../../../shared/timeline.ts';
import type { Clip } from '../../../shared/types.ts';

export default function CreateList() {
  const nav = useNavigate();
  const { data } = useResource<Clip[]>('/clips', ['clips']);
  const create = async () => {
    const c = await api<Clip>('POST', '/clips', { title: '새 클립' });
    nav(`/create/${c.id}`);
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>만들기</h1>
          <p className="muted">대본과 사진을 주고 라이브러리에서 기법을 고르면 AI가 lemo-opuscar 방식으로 영상을 코드로 만들어요. 결과를 보며 시간별로 고칠 수 있어요.</p>
        </div>
        <button className="btn primary" onClick={create}>
          + 새 클립
        </button>
      </div>
      {data && !data.length && <div className="empty">아직 클립이 없어요. "새 클립"으로 시작하세요.</div>}
      <div className="grid">
        {(data ?? []).map((c) => {
          const last = c.versions.at(-1);
          return (
            <div key={c.id} className="card tech" onClick={() => nav(`/create/${c.id}`)}>
              <div className="thumb">
                {last ? <video src={`/api/clips/${c.id}/video/${last.n}#t=0.5`} muted preload="metadata" /> : <div className="thumb-empty">{c.photos.length ? `사진 ${c.photos.length}장` : '초안'}</div>}
                <span className="chip">
                  <StatusBadge status={c.status} />
                </span>
              </div>
              <div className="tech-body">
                <div className="title">{c.title}</div>
                <div className="muted small clamp2">{c.script || '대본 없음'}</div>
                <div className="muted tiny">
                  {last ? `버전 ${last.n} · ${fmtTime(last.duration, false)}` : '아직 영상 없음'} · 기법 {c.techniqueIds.length}개
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
