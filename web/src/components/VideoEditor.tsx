// The built-in editor: a player with a timeline of scenes, frame stepping,
// in/out marks and time-coded revision notes.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fmtTime, parseTime } from '../../../shared/timeline.ts';
import { newNoteId } from '../api.ts';
import { Modal } from './common.tsx';
import TechniquePicker from './TechniquePicker.tsx';
import { useResource } from '../api.ts';
import type { Technique, TimeNote } from '../../../shared/types.ts';

export interface EditorSegment {
  start: number;
  end: number;
  label: string;
  sub?: string;
  /** Lane index; crossfading clips sit on alternating lanes. */
  lane?: number;
}

interface Props {
  src: string | null;
  duration: number;
  fps?: number;
  segments: EditorSegment[];
  notes: TimeNote[];
  onNotesChange?: (notes: TimeNote[]) => void;
  /** Notes are read-only (an older version). */
  readOnly?: boolean;
  /** Sequence editor: a note can target the edit instead of a clip. */
  allowScope?: boolean;
  /** Where a note at time t will be sent (shown under each note). */
  describeTarget?: (n: TimeNote) => string | null;
  onSubmit?: (notes: TimeNote[]) => void;
  submitLabel?: string;
  busy?: boolean;
  toolbarExtra?: ReactNode;
  /** Reports the playhead, e.g. to drive a live preview. */
  onTime?: (t: number) => void;
  /** Notes get a "추출변경" button: pick Library techniques to rebuild that part with. */
  techniqueChange?: boolean;
}

const COLORS = ['#ff5c39', '#3d9cff', '#2ec27e', '#c061cb', '#f5c211', '#26a3a3', '#e66100', '#8f8fff'];

export default function VideoEditor(p: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dur, setDur] = useState(p.duration || 0);
  const [rate, setRate] = useState(1);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Seconds the < and > buttons (and keys) jump; remembered in this browser.
  const [step, setStepState] = useState(() => {
    try {
      const v = Number(localStorage.getItem('motionary.step'));
      return v > 0 ? v : 1;
    } catch {
      return 1;
    }
  });
  const setStep = (v: number) => {
    setStepState(v);
    try {
      localStorage.setItem('motionary.step', String(v));
    } catch {}
  };
  const fps = p.fps || 24;
  const D = Math.max(0.01, dur || p.duration || 0.01);

  useEffect(() => setDur(p.duration || 0), [p.duration, p.src]);
  useEffect(() => {
    if (video.current) video.current.playbackRate = rate;
  }, [rate]);

  // Keep the playhead smooth while playing.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const v = video.current;
      if (v) {
        setT(v.currentTime);
        p.onTime?.(v.currentTime);
      }
      raf = requestAnimationFrame(loop);
    };
    if (playing) raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, p.onTime]);

  const seek = useCallback(
    (time: number) => {
      const v = video.current;
      const c = Math.max(0, Math.min(D, time));
      if (v) v.currentTime = c;
      setT(c);
      p.onTime?.(c);
    },
    [D, p.onTime],
  );

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  }, []);

  // A timeline part is selected when the in/out marks are exactly its range.
  const selSeg = useMemo(() => {
    if (markIn == null || markOut == null) return -1;
    return p.segments.findIndex((s) => Math.abs(s.start - markIn) < 1e-6 && Math.abs(s.end - markOut) < 1e-6);
  }, [p.segments, markIn, markOut]);
  const selectSeg = (i: number) => {
    const s = p.segments[i];
    video.current?.pause();
    if (i === selSeg) {
      setMarkIn(null);
      setMarkOut(null);
      return;
    }
    setMarkIn(s.start);
    setMarkOut(s.end);
    seek(s.start);
  };

  const addNote = useCallback(() => {
    if (!p.onNotesChange || p.readOnly) return;
    const label = selSeg >= 0 ? p.segments[selSeg].label : undefined;
    let start = t;
    let end: number | null = null;
    if (markIn != null && markOut != null && markOut > markIn) {
      start = markIn;
      end = markOut;
    } else if (markIn != null && t > markIn) {
      start = markIn;
      end = t;
    }
    const n: TimeNote = { id: newNoteId(), start: Math.round(start * 100) / 100, end: end == null ? null : Math.round(end * 100) / 100, text: '', scope: 'clip', ...(label ? { label } : {}) };
    video.current?.pause();
    p.onNotesChange([...p.notes, n].sort((a, b) => a.start - b.start));
    setEditingId(n.id);
    setMarkIn(null);
    setMarkOut(null);
  }, [p, t, markIn, markOut, selSeg]);

  const jump = useCallback(
    (dir: 1 | -1) => {
      video.current?.pause();
      seek(t + dir * step);
    },
    [seek, t, step],
  );

  // Keyboard: space, < / > (step), ←/→ (frame; shift = 1 s), I / O marks, N note, J/K/L.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const step = e.shiftKey ? 1 : 1 / fps;
      if (e.key === '>' || e.key === '.') {
        e.preventDefault();
        jump(1);
      } else if (e.key === '<' || e.key === ',') {
        e.preventDefault();
        jump(-1);
      } else if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        toggle();
      } else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        video.current?.pause();
        seek(t - step);
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        video.current?.pause();
        seek(t + step);
      } else if (e.key === 'i' || e.key === 'I') setMarkIn(t);
      else if (e.key === 'o' || e.key === 'O') setMarkOut(t);
      else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        addNote();
      } else if (e.key === 'Home') seek(0);
      else if (e.key === 'End') seek(D);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [t, fps, seek, toggle, addNote, D, jump]);

  // Scrub on the timeline.
  const scrubFrom = (clientX: number) => {
    const el = track.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left + el.scrollLeft;
    seek((x / (el.scrollWidth || r.width)) * D);
  };
  const onTrackDown = (e: React.MouseEvent) => {
    video.current?.pause();
    scrubFrom(e.clientX);
    const move = (ev: MouseEvent) => scrubFrom(ev.clientX);
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const ticks = useMemo(() => {
    const widthPx = (track.current?.clientWidth || 900) * zoom;
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = steps.find((s) => (s / D) * widthPx > 70) ?? 600;
    const out: number[] = [];
    for (let x = 0; x <= D + 1e-6; x += step) out.push(x);
    return { out, frac: step < 1 };
  }, [D, zoom]);

  const pct = (v: number) => `${(Math.max(0, Math.min(D, v)) / D) * 100}%`;
  const updateNote = (id: string, patch: Partial<TimeNote>) => p.onNotesChange?.(p.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  const removeNote = (id: string) => p.onNotesChange?.(p.notes.filter((n) => n.id !== id));
  const current = p.segments.filter((s) => t >= s.start && t < s.end);
  const lanes = Math.max(1, ...p.segments.map((s) => (s.lane ?? 0) + 1));
  const ready = p.notes.filter((n) => n.text.trim() || n.techniqueIds?.length);

  return (
    <div className="editor">
      <div className="player">
        {p.src ? (
          <video
            ref={video}
            src={p.src}
            onClick={toggle}
            onPlay={() => setPlaying(true)}
            onPause={() => {
              setPlaying(false);
              setT(video.current?.currentTime ?? 0);
            }}
            onLoadedMetadata={(e) => setDur(e.currentTarget.duration || p.duration)}
            onSeeked={(e) => setT(e.currentTarget.currentTime)}
            onEnded={() => setPlaying(false)}
            preload="auto"
            playsInline
          />
        ) : (
          <div className="player-empty">아직 영상이 없습니다</div>
        )}
        {current.length > 0 && <div className="scene-chip">{current.map((s) => s.label).join(' / ')}</div>}
      </div>

      <div className="transport">
        <button className="btn icon primary" onClick={toggle} title="재생/정지 (Space)">
          {playing ? '❚❚' : '▶'}
        </button>
        <button className="btn small" onClick={() => jump(-1)} title={`${step}초 뒤로 (<)`}>
          ‹ 뒤로
        </button>
        <button className="btn small" onClick={() => jump(1)} title={`${step}초 앞으로 (>)`}>
          앞으로 ›
        </button>
        <label className="small muted row gap" title="뒤로/앞으로 한 번에 움직이는 시간">
          간격
          <input
            className="step-input"
            type="number"
            min={0.04}
            step={0.5}
            value={step}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v > 0) setStep(Math.min(600, v));
            }}
          />
          초
        </label>
        <button className="btn icon" onClick={() => seek(t - 1 / fps)} title="이전 프레임 (←)">
          ◀︎❙
        </button>
        <button className="btn icon" onClick={() => seek(t + 1 / fps)} title="다음 프레임 (→)">
          ❙▶︎
        </button>
        <span className="timecode">
          {fmtTime(t)} <span className="muted">/ {fmtTime(D)}</span>
        </span>
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))} title="재생 속도">
          {[0.25, 0.5, 1, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <span className="sep" />
        <button className={`btn small ${markIn != null ? 'on' : ''}`} onClick={() => setMarkIn(markIn == null ? t : null)} title="구간 시작 (I)">
          시작 {markIn != null ? fmtTime(markIn) : 'I'}
        </button>
        <button className={`btn small ${markOut != null ? 'on' : ''}`} onClick={() => setMarkOut(markOut == null ? t : null)} title="구간 끝 (O)">
          끝 {markOut != null ? fmtTime(markOut) : 'O'}
        </button>
        {!p.readOnly && p.onNotesChange && (
          <button className="btn small accent" onClick={addNote} title="지금 위치(또는 선택한 구간)에 수정사항 추가 (N)">
            {selSeg >= 0 ? `+ 이 구간 수정 (${p.segments[selSeg].label.slice(0, 16)}${p.segments[selSeg].label.length > 16 ? '…' : ''})` : '+ 수정 추가'}
          </button>
        )}
        {p.onSubmit && !p.readOnly && (
          <button className="btn small primary" disabled={!ready.length || p.busy} onClick={() => p.onSubmit!(ready)} title="적어 둔 수정사항을 AI에게 보내요">
            {p.submitLabel ?? '수정사항 적용'} {ready.length > 0 && `(${ready.length})`}
          </button>
        )}
        <span className="grow" />
        <label className="small muted zoom">
          확대
          <input type="range" min={1} max={8} step={0.5} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
        </label>
        {p.toolbarExtra}
      </div>

      <div className="timeline" ref={track} onMouseDown={onTrackDown}>
        <div className="timeline-inner" style={{ width: `${zoom * 100}%` }}>
          <div className="ruler">
            {ticks.out.map((x) => (
              <span key={x} style={{ left: pct(x) }}>
                {fmtTime(x, ticks.frac)}
              </span>
            ))}
          </div>
          <div className="lane-segs" style={{ height: lanes * 30 }}>
            {p.segments.map((s, i) => (
              <div
                key={i}
                className={`seg ${i === selSeg ? 'sel' : ''}`}
                style={{ left: pct(s.start), width: `calc(${pct(s.end - s.start + 0)} - 2px)`, top: (s.lane ?? 0) * 30, background: COLORS[i % COLORS.length] }}
                title={`${s.label}${s.sub ? ` · ${s.sub}` : ''} (${fmtTime(s.start)}–${fmtTime(s.end)})\n클릭: 이 구간 선택`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  selectSeg(i);
                }}
              >
                <span>{s.label}</span>
              </div>
            ))}
          </div>
          <div className="lane-notes">
            {p.notes.map((n, i) => (
              <div
                key={n.id}
                className={`note-mark ${n.scope === 'sequence' ? 'seqscope' : ''} ${editingId === n.id ? 'sel' : ''}`}
                style={{ left: pct(n.start), width: n.end != null && n.end > n.start ? pct(n.end - n.start) : undefined }}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  seek(n.start);
                  setEditingId(n.id);
                }}
                title={n.text}
              >
                {i + 1}
              </div>
            ))}
          </div>
          {markIn != null && <div className="mark in" style={{ left: pct(markIn) }} />}
          {markOut != null && <div className="mark out" style={{ left: pct(markOut) }} />}
          {markIn != null && markOut != null && markOut > markIn && <div className="mark-range" style={{ left: pct(markIn), width: pct(markOut - markIn) }} />}
          <div className="playhead" style={{ left: pct(t) }} />
        </div>
      </div>
      <div className="hint muted small">Space 재생 · &lt; / &gt; 간격만큼 이동 · ←/→ 프레임 이동 (Shift: 1초) · 장면 블록 클릭: 구간 선택 · I/O 구간 표시 · N 수정 추가</div>

      {p.onNotesChange && (
        <div className="notes">
          <div className="notes-head">
            <h4>수정사항 {p.notes.length > 0 && <span className="muted">({p.notes.length})</span>}</h4>
          </div>
          {p.readOnly && <div className="muted small">이전 버전을 보고 있습니다. 수정 노트는 최신 버전에서 남길 수 있어요.</div>}
          {!p.notes.length && !p.readOnly && <div className="muted small pad">영상을 보다가 고칠 곳에서 <b>N</b>을 누르거나 "+ 수정 추가"를 눌러 시간과 수정 내용을 남기고, 다 적었으면 "수정사항 적용"을 누르세요.</div>}
          {p.notes.map((n, i) => (
            <NoteRow
              key={n.id}
              n={n}
              i={i}
              focus={editingId === n.id}
              readOnly={p.readOnly}
              allowScope={p.allowScope}
              target={p.describeTarget?.(n) ?? null}
              techniqueChange={p.techniqueChange}
              current={n.label ? p.segments.find((s) => s.label === n.label)?.sub : undefined}
              onSeek={() => seek(n.start)}
              onChange={(patch) => updateNote(n.id, patch)}
              onRemove={() => removeNote(n.id)}
              onFocus={() => setEditingId(n.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TimeInput({ value, onChange, placeholder, disabled }: { value: number | null | undefined; onChange: (v: number | null) => void; placeholder?: string; disabled?: boolean }) {
  const [s, setS] = useState(value == null ? '' : fmtTime(value));
  useEffect(() => setS(value == null ? '' : fmtTime(value)), [value]);
  return (
    <input
      className="time-input"
      value={s}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => setS(e.target.value)}
      onBlur={() => {
        if (!s.trim()) return onChange(null);
        const v = parseTime(s);
        if (Number.isFinite(v)) onChange(Math.round(v * 100) / 100);
        else setS(value == null ? '' : fmtTime(value));
      }}
    />
  );
}

function NoteRow(p: {
  n: TimeNote;
  i: number;
  focus: boolean;
  readOnly?: boolean;
  allowScope?: boolean;
  target: string | null;
  techniqueChange?: boolean;
  /** What the note's part uses now (from timeline.json). */
  current?: string;
  onSeek: () => void;
  onChange: (patch: Partial<TimeNote>) => void;
  onRemove: () => void;
  onFocus: () => void;
}) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [picking, setPicking] = useState(false);
  const { data: techs } = useResource<Technique[]>(p.techniqueChange ? '/techniques' : null, ['techniques']);
  const picked = p.n.techniqueIds ?? [];
  useEffect(() => {
    if (p.focus && ta.current && !p.n.text) ta.current.focus();
  }, [p.focus, p.n.text]);
  return (
    <div className={`note-row ${p.focus ? 'sel' : ''}`} onClick={p.onFocus}>
      <button className="note-num" onClick={p.onSeek} title="이 위치로 이동">
        {p.i + 1}
      </button>
      <div className="note-times">
        <TimeInput value={p.n.start} onChange={(v) => v != null && p.onChange({ start: v })} disabled={p.readOnly} />
        <span className="muted">~</span>
        <TimeInput value={p.n.end} onChange={(v) => p.onChange({ end: v })} placeholder="끝(선택)" disabled={p.readOnly} />
      </div>
      <div className="grow">
        <textarea
          ref={ta}
          rows={2}
          value={p.n.text}
          readOnly={p.readOnly}
          placeholder="무엇을 어떻게 고칠까요? 예: 제목 글자가 너무 빨리 사라져요. 1초 더 머물게 해 주세요."
          onChange={(e) => p.onChange({ text: e.target.value })}
        />
        <div className="note-foot small">
          {p.n.label && <span className="muted">구간: {p.n.label}</span>}
          {picked.length > 0 && (
            <span className="note-techs">
              추출 → {picked.map((id) => techs?.find((t) => t.id === id)?.name ?? '…').join(', ')}
            </span>
          )}
          {p.allowScope && (
            <label>
              <input type="checkbox" checked={p.n.scope === 'sequence'} disabled={p.readOnly} onChange={(e) => p.onChange({ scope: e.target.checked ? 'sequence' : 'clip' })} /> 편집(순서·자르기·전환) 수정
            </label>
          )}
          {p.target && <span className="muted">→ {p.target}</span>}
        </div>
      </div>
      {p.techniqueChange && !p.readOnly && (
        <button className={`btn small ${picked.length ? 'on' : ''}`} onClick={() => setPicking(true)} title="이 구간에 쓸 추출(기법)을 라이브러리에서 바꿔요">
          추출변경{picked.length ? ` (${picked.length})` : ''}
        </button>
      )}
      {!p.readOnly && (
        <button className="btn ghost small danger" onClick={p.onRemove} title="이 수정사항 삭제">
          삭제
        </button>
      )}
      {picking && (
        <Modal title={`추출변경${p.n.label ? `: ${p.n.label}` : ''}`} onClose={() => setPicking(false)}>
          <p className="muted small">
            {p.current ? <>지금 이 구간에 쓰인 것: <b>{p.current}</b>. </> : null}
            고른 추출로 이 구간만 다시 만들도록 AI에게 전달해요. 시간과 나머지 부분은 그대로 둬요.
          </p>
          <TechniquePicker value={picked} onChange={(ids) => p.onChange({ techniqueIds: ids.length ? ids : undefined })} />
        </Modal>
      )}
    </div>
  );
}
