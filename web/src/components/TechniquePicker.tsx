import { useMemo, useState } from 'react';
import { useResource } from '../api.ts';
import { categoryLabel } from '../pages/Library.tsx';
import type { Technique } from '../../../shared/types.ts';

/** Choose techniques from the library; the order is the order they are given to the agent. */
export default function TechniquePicker({ value, onChange, disabled }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const { data } = useResource<Technique[]>('/techniques', ['techniques']);
  const [q, setQ] = useState('');
  const byId = useMemo(() => new Map((data ?? []).map((t) => [t.id, t])), [data]);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data ?? []).filter((t) => !value.includes(t.id) && (!s || `${t.name} ${t.summary} ${t.tags.join(' ')} ${categoryLabel[t.category]}`.toLowerCase().includes(s)));
  }, [data, q, value]);
  const move = (i: number, d: number) => {
    const next = value.slice();
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <div className="picker">
      <div className="picked">
        {!value.length && <div className="muted small">선택한 기법이 없어요. 아래에서 고르세요.</div>}
        {value.map((id, i) => {
          const t = byId.get(id);
          return (
            <div key={id} className="picked-row">
              {t?.hasThumb ? <img src={`/api/techniques/${id}/thumb`} alt="" /> : <div className="mini-thumb" />}
              <div className="grow">
                <div className="title small">{t?.name ?? '(삭제된 기법)'}</div>
                <div className="muted tiny clamp1">{t ? `${categoryLabel[t.category]} · ${t.summary}` : ''}</div>
              </div>
              {!disabled && (
                <>
                  <button className="btn ghost tiny" onClick={() => move(i, -1)} title="위로">
                    ↑
                  </button>
                  <button className="btn ghost tiny" onClick={() => move(i, 1)} title="아래로">
                    ↓
                  </button>
                  <button className="btn ghost tiny" onClick={() => onChange(value.filter((x) => x !== id))} title="빼기">
                    ✕
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
      {!disabled && (
        <>
          <input className="search" placeholder="라이브러리에서 기법 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="pick-list">
            {data && !data.length && <div className="muted small pad">라이브러리가 비어 있어요. 먼저 유튜브 영상을 분석하거나 기법을 직접 추가하세요.</div>}
            {filtered.map((t) => (
              <button key={t.id} className="pick-item" onClick={() => onChange([...value, t.id])}>
                {t.hasThumb ? <img src={`/api/techniques/${t.id}/thumb`} alt="" loading="lazy" /> : <div className="mini-thumb" />}
                <span className="grow">
                  <span className="title small">{t.name}</span>
                  <span className="muted tiny clamp1">
                    {categoryLabel[t.category]} · {t.summary}
                  </span>
                </span>
                <span className="plus">+</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
