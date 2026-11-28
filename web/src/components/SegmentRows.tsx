// The Create page's rows: each row is one part of the clip, with its photos, its script
// and the Library extractions (techniques) it uses. Rows play in order.

import { useMemo, useRef, useState } from 'react';
import { api, useResource } from '../api.ts';
import { Modal } from './common.tsx';
import TechniquePicker from './TechniquePicker.tsx';
import { categoryLabel } from '../pages/Library.tsx';
import { emptySegment } from '../../../shared/segments.ts';
import type { Clip, ClipSegment, Technique, VideoSource } from '../../../shared/types.ts';

const PHOTO_DRAG = 'application/x-motionary-photo';

interface Props {
  clip: Clip;
  segments: ClipSegment[];
  /** Takes the new rows, or a function of the current ones (for updates after an await). */
  onChange: (segs: ClipSegment[] | ((cur: ClipSegment[]) => ClipSegment[])) => void;
  /** Saves the rows now (before an upload that targets one of them). */
  flush: (segs: ClipSegment[]) => Promise<void>;
  onClip: (c: Clip) => void;
  /** Where each row plays in the recorded narration, when it is current. */
  times?: ({ start: number; end: number } | null)[] | null;
  disabled?: boolean;
  onError: (msg: string | null) => void;
}

export default function SegmentRows({ clip, segments, onChange, flush, onClip, times, disabled, onError }: Props) {
  const [picking, setPicking] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const { data: techniques } = useResource<Technique[]>('/techniques', ['techniques']);
  const { data: sources } = useResource<VideoSource[]>('/sources', ['sources']);
  const byId = useMemo(() => new Map((techniques ?? []).map((t) => [t.id, t])), [techniques]);
  const photoName = (f: string) => clip.photos.find((p) => p.file === f)?.name ?? f;

  const set = (id: string, p: Partial<ClipSegment>) => onChange(segments.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= segments.length) return;
    const next = segments.slice();
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const remove = (g: ClipSegment) => {
    if ((g.script.trim() || g.photos.length) && !confirm('이 장면을 지울까요? (사진은 클립에 남아요)')) return;
    onChange(segments.length > 1 ? segments.filter((s) => s.id !== g.id) : [emptySegment()]);
  };

  const upload = async (g: ClipSegment, files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (!images.length || disabled) return;
    setUploading(g.id);
    onError(null);
    try {
      // The server only knows rows it has saved.
      await flush(segments);
      const fd = new FormData();
      images.forEach((f, i) => fd.append('files', f, f.name && f.name !== 'image.png' ? f.name : `pasted_${Date.now()}_${i + 1}.${f.type.split('/')[1] || 'png'}`));
      const c = await api<Clip>('POST', `/clips/${clip.id}/photos?segment=${encodeURIComponent(g.id)}`, fd);
      onClip(c);
      const added = c.segments?.find((s) => s.id === g.id)?.photos ?? [];
      onChange((cur) => cur.map((s) => (s.id === g.id ? { ...s, photos: [...s.photos, ...added.filter((f) => !s.photos.includes(f))] } : s)));
    } catch (e: any) {
      onError(e.message);
    } finally {
      setUploading(null);
    }
  };
  const removePhoto = async (g: ClipSegment, file: string) => {
    // A photo used in another row only leaves this row; otherwise the file goes too.
    const elsewhere = segments.some((s) => s.id !== g.id && s.photos.includes(file));
    const next = segments.map((s) => (s.id === g.id ? { ...s, photos: s.photos.filter((f) => f !== file) } : s));
    onChange(next);
    if (!elsewhere) {
      try {
        await flush(next);
        onClip(await api<Clip>('DELETE', `/clips/${clip.id}/photos/${encodeURIComponent(file)}`));
      } catch (e: any) {
        onError(e.message);
      }
    }
  };
  const movePhoto = (file: string, from: string, to: string) => {
    if (from === to) return;
    onChange(segments.map((s) => (s.id === from ? { ...s, photos: s.photos.filter((f) => f !== file) } : s.id === to && !s.photos.includes(file) ? { ...s, photos: [...s.photos, file] } : s)));
  };

  /** Picking a part of a range extraction also brings that range's shared look (when the Library has one). */
  const withCommon = (prev: string[], next: string[]) => {
    const out = next.slice();
    for (const id of next) {
      if (prev.includes(id)) continue;
      const t = byId.get(id) as (Technique & { role?: string }) | undefined;
      if (!t?.source || t.role === 'common') continue;
      const src = (sources ?? []).find((s) => s.id === t.source!.sourceId) as (VideoSource & { commonTechniqueId?: string }) | undefined;
      const common = src?.commonTechniqueId;
      if (common && byId.has(common) && !out.includes(common)) out.splice(out.indexOf(id), 0, common);
    }
    return out;
  };

  const pickingSeg = segments.find((s) => s.id === picking);
  return (
    <div className="seg-rows">
      {segments.map((g, i) => {
        const t = times?.[i];
        return (
          <div
            key={g.id}
            className="seg-row"
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.some((f) => f.type.startsWith('image/'))) {
                e.preventDefault();
                void upload(g, files);
              }
            }}
          >
            <div className="seg-num">
              <b>{i + 1}</b>
              {t && <span className="muted tiny">{`${t.start.toFixed(1)}–${t.end.toFixed(1)}s`}</span>}
              {!disabled && (
                <span className="seg-move">
                  <button className="btn ghost tiny" title="위로" disabled={i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button className="btn ghost tiny" title="아래로" disabled={i === segments.length - 1} onClick={() => move(i, 1)}>
                    ↓
                  </button>
                </span>
              )}
            </div>

            <PhotoBox
              clipId={clip.id}
              seg={g}
              name={photoName}
              disabled={disabled}
              busy={uploading === g.id}
              onFiles={(files) => void upload(g, files)}
              onRemove={(f) => void removePhoto(g, f)}
              onMoveIn={(file, from) => movePhoto(file, from, g.id)}
            />

            <textarea
              className="seg-script"
              rows={4}
              value={g.script}
              disabled={disabled}
              placeholder={i === 0 ? '이 장면의 대본 (내레이션으로 읽어요). 여러 줄 가능.\n예) 오늘은 우리 가족 커피 농장을 소개할게요.' : '이 장면의 대본'}
              onChange={(e) => set(g.id, { script: e.target.value })}
            />

            <div className="seg-pick">
              <button className="btn small" disabled={disabled} onClick={() => setPicking(g.id)}>
                {g.techniqueIds.length ? `추출 ${g.techniqueIds.length}개` : '추출 선택'}
              </button>
              {g.techniqueIds.map((id) => {
                const tq = byId.get(id);
                return (
                  <div key={id} className="seg-tech" title={tq ? `${categoryLabel[tq.category]} · ${tq.summary}` : ''}>
                    {tq?.hasThumb ? <img src={`/api/techniques/${id}/thumb`} alt="" /> : null}
                    <span className="clamp1">{tq?.name ?? '(삭제됨)'}</span>
                  </div>
                );
              })}
              {!disabled && (
                <button className="btn ghost tiny danger seg-del" title="장면 삭제" onClick={() => remove(g)}>
                  장면 삭제
                </button>
              )}
            </div>
          </div>
        );
      })}
      {!disabled && (
        <button className="btn seg-add" onClick={() => onChange([...segments, emptySegment()])}>
          + 장면 추가
        </button>
      )}
      {pickingSeg && (
        <Modal title={`장면 ${segments.indexOf(pickingSeg) + 1}에 쓸 추출 (라이브러리)`} onClose={() => setPicking(null)}>
          <p className="muted small">고른 순서대로 AI에게 전달돼요. 구간 추출의 한 부분을 고르면 그 구간의 공통 스타일도 함께 들어가요.</p>
          <TechniquePicker value={pickingSeg.techniqueIds} onChange={(ids) => set(pickingSeg.id, { techniqueIds: withCommon(pickingSeg.techniqueIds, ids) })} />
        </Modal>
      )}
    </div>
  );
}

/** A row's photos: click to choose files, paste from the clipboard, or drop files (or a photo from another row). */
function PhotoBox(p: {
  clipId: string;
  seg: ClipSegment;
  name: (f: string) => string;
  disabled?: boolean;
  busy?: boolean;
  onFiles: (files: File[]) => void;
  onRemove: (file: string) => void;
  onMoveIn: (file: string, from: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const empty = !p.seg.photos.length;
  return (
    <div
      className={`seg-photos ${over ? 'over' : ''} ${empty ? 'empty' : ''}`}
      tabIndex={p.disabled ? -1 : 0}
      title="클릭해서 고르기 · Ctrl/⌘+V 붙여넣기 · 끌어다 놓기"
      onClick={(e) => {
        if (!p.disabled && e.target === e.currentTarget) input.current?.click();
      }}
      onKeyDown={(e) => {
        if (!p.disabled && (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          input.current?.click();
        }
      }}
      onDragOver={(e) => {
        if (p.disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (p.disabled) return;
        const moved = e.dataTransfer.getData(PHOTO_DRAG);
        if (moved) {
          const { file, from } = JSON.parse(moved);
          return p.onMoveIn(file, from);
        }
        p.onFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {p.seg.photos.map((f) => (
        <div
          key={f}
          className="seg-photo"
          draggable={!p.disabled}
          onDragStart={(e) => e.dataTransfer.setData(PHOTO_DRAG, JSON.stringify({ file: f, from: p.seg.id }))}
          title={`${p.name(f)} (다른 장면으로 끌어 옮길 수 있어요)`}
        >
          <img src={`/api/clips/${p.clipId}/photos/${f}`} alt={p.name(f)} />
          {!p.disabled && (
            <button className="x" onClick={() => p.onRemove(f)} title="빼기">
              ✕
            </button>
          )}
        </div>
      ))}
      {p.busy ? (
        <span className="muted tiny">올리는 중…</span>
      ) : empty ? (
        <span className="seg-photo-hint" onClick={() => !p.disabled && input.current?.click()}>
          사진
          <span className="tiny muted">선택 · 붙여넣기 · 끌어놓기</span>
        </span>
      ) : (
        !p.disabled && (
          <button className="seg-photo add" onClick={() => input.current?.click()} title="사진 더 넣기">
            +
          </button>
        )
      )}
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          p.onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
    </div>
  );
}
