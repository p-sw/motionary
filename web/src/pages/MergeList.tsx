import { useNavigate } from 'react-router-dom';
import { api, useResource } from '../api.ts';
import { StatusBadge } from '../components/common.tsx';
import { fmtTime } from '../../../shared/timeline.ts';
import type { Sequence } from '../../../shared/types.ts';

export default function MergeList() {
  const nav = useNavigate();
  const { data } = useResource<Sequence[]>('/sequences', ['sequences']);
  const create = async () => {
    const s = await api<Sequence>('POST', '/sequences', { title: '새 합치기' });
    nav(`/merge/${s.id}`);
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>합치기</h1>
          <p className="muted">만든 클립들을 순서대로 이어 하나의 긴 영상으로 만들어요. 합친 영상에서 남긴 수정 노트는 해당 클립으로 자동으로 전달돼요.</p>
        </div>
        <button className="btn primary" onClick={create}>
          + 새 합치기
        </button>
      </div>
      {data && !data.length && <div className="empty">아직 합친 영상이 없어요.</div>}
      <div className="grid">
        {(data ?? []).map((s) => {
          const last = s.versions.at(-1);
          return (
            <div key={s.id} className="card tech" onClick={() => nav(`/merge/${s.id}`)}>
              <div className="thumb">
                {last ? <video src={`/api/sequences/${s.id}/video/${last.n}#t=0.5`} muted preload="metadata" /> : <div className="thumb-empty">클립 {s.items.length}개</div>}
                <span className="chip">
                  <StatusBadge status={s.status} />
                </span>
              </div>
              <div className="tech-body">
                <div className="title">{s.title}</div>
                <div className="muted tiny">
                  클립 {s.items.length}개{last ? ` · 버전 ${last.n} · ${fmtTime(last.duration, false)}` : ''}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
