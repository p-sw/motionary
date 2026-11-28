import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useDebounced, useResource } from '../api.ts';
import { ErrorNote, useAsync } from './common.tsx';
import { BUILTIN_SFX, cueTime, sfxLabel, splitScript } from '../../../shared/narration.ts';
import type { Clip, SfxCue } from '../../../shared/types.ts';

interface Voices {
  edge: { id: string; label: string }[];
  say: { id: string; label: string; lang: string }[];
  elevenlabs: { id: string; label: string }[];
  elevenlabsError?: string;
}

const engineName: Record<string, string> = { edge: 'Edge TTS', say: 'macOS say', elevenlabs: 'ElevenLabs', fake: '테스트 음' };
const newCueId = () => 's' + Math.random().toString(36).slice(2, 10);

/**
 * The narration recorded from the script (its length is the clip's length) and the sound
 * effects placed on it. Lives inside the clip setup, next to the script.
 */
export default function NarrationPanel({
  clip,
  script,
  narrator,
  onNarrator,
  disabled,
  onClip,
}: {
  clip: Clip;
  /** The script as typed now (may be ahead of the saved clip). */
  script: string;
  narrator: string;
  onNarrator: (v: string) => void;
  disabled?: boolean;
  onClip: (c: Clip) => void;
}) {
  const { data: voices } = useResource<Voices>('/tts/voices', ['settings']);
  const { busy, error, run } = useAsync();
  const [cues, setCues] = useState<SfxCue[]>(clip.sfx ?? []);
  const [nonce, setNonce] = useState(0);
  const [mixing, setMixing] = useState(false);
  const preview = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    setCues(clip.sfx ?? []);
    // Only when switching clips; local edits win while editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  const n = clip.narration;
  const lines = useMemo(() => splitScript(script), [script]);
  const stale = useMemo(() => {
    if (!lines.length) return false;
    if (!n) return true;
    if (n.lines.length !== lines.length || n.lines.some((l, i) => l.text !== lines[i].text)) return true;
    return !!narrator && narrator !== `${n.engine}:${n.voice}`;
  }, [lines, n, narrator]);

  const record = (force = false) =>
    run(async () => {
      // Make sure the server has the script as typed before it records.
      await api('PUT', `/clips/${clip.id}`, { script, settings: { ...clip.settings, narrator } });
      const c = await api<Clip>('POST', `/clips/${clip.id}/narration`, { force });
      onClip(c);
      setNonce((x) => x + 1);
    });

  // Saving cues re-mixes the preview, so the player plays them right away.
  const remix = useDebounced(async (next: SfxCue[]) => {
    setMixing(true);
    try {
      await api('PUT', `/clips/${clip.id}`, { sfx: next });
      if (clip.narration) onClip(await api<Clip>('POST', `/clips/${clip.id}/narration`));
      setNonce((x) => x + 1);
    } catch {
    } finally {
      setMixing(false);
    }
  }, 700);
  const setAll = (next: SfxCue[]) => {
    setCues(next);
    remix(next);
  };
  const setCue = (id: string, p: Partial<SfxCue>) => setAll(cues.map((c) => (c.id === id ? { ...c, ...p } : c)));
  const addCue = (line: number | null) => setAll([...cues, { id: newCueId(), sound: 'builtin:whoosh', line, offset: 0, volume: 1 }]);

  const play = (sound: string) => {
    const src = sound.startsWith('builtin:') ? `/api/sfx/builtin/${sound.slice(8)}` : `/api/clips/${clip.id}/sfx-files/${encodeURIComponent(sound.slice(5))}`;
    preview.current?.pause();
    preview.current = new Audio(src);
    void preview.current.play().catch(() => {});
  };
  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of Array.from(files)) fd.append('files', f);
    run(async () => onClip(await api<Clip>('POST', `/clips/${clip.id}/sfx-files`, fd)));
  };
  const files = clip.sfxFiles ?? [];
  const soundOptions = (
    <>
      <optgroup label="기본 효과음">
        {BUILTIN_SFX.map((b) => (
          <option key={b.id} value={`builtin:${b.id}`}>
            {b.label}
          </option>
        ))}
      </optgroup>
      {files.length > 0 && (
        <optgroup label="올린 파일">
          {files.map((f) => (
            <option key={f.file} value={`file:${f.file}`}>
              {f.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  const shownLines = n && !stale ? n.lines : lines.map((l, i) => ({ index: i, text: l.text, start: NaN, end: NaN, sceneStart: l.sceneStart }));
  const cuesFor = (i: number | null) => cues.filter((c) => c.line === i);
  const orphan = cues.filter((c) => c.line != null && c.line >= shownLines.length);

  const cueRow = (c: SfxCue) => {
    const t = n && !stale ? cueTime(c, n.lines) : null;
    return (
      <div key={c.id} className="cue">
        <span className="cue-icon">♪</span>
        <select value={c.sound} disabled={disabled} onChange={(e) => setCue(c.id, { sound: e.target.value })}>
          {soundOptions}
          {!/^builtin:|^file:/.test(c.sound) || (c.sound.startsWith('file:') && !files.some((f) => `file:${f.file}` === c.sound)) ? <option value={c.sound}>{sfxLabel(c.sound, files)} (없음)</option> : null}
        </select>
        <button className="btn tiny ghost" title="들어 보기" onClick={() => play(c.sound)}>
          ▶
        </button>
        <label className="cue-num" title={c.line == null ? '클립 시작부터 초' : '이 문장이 시작하고 몇 초 뒤 (음수면 앞)'}>
          {c.line == null ? '시각' : '+'}
          <input type="number" step={0.05} value={c.offset} disabled={disabled} onChange={(e) => setCue(c.id, { offset: Number(e.target.value) || 0 })} />초
        </label>
        <label className="cue-num" title="소리 크기">
          🔊
          <input type="number" min={0} max={200} step={10} value={Math.round(c.volume * 100)} disabled={disabled} onChange={(e) => setCue(c.id, { volume: Math.min(2, Math.max(0, (Number(e.target.value) || 0) / 100)) })} />%
        </label>
        {t != null && <span className="muted tiny">{t.toFixed(2)}초</span>}
        <span className="grow" />
        {!disabled && (
          <button className="btn tiny ghost danger" onClick={() => setAll(cues.filter((x) => x.id !== c.id))}>
            ✕
          </button>
        )}
      </div>
    );
  };

  const voiceValue = narrator || '';
  return (
    <div className="narration">
      <div className="row gap wrap narration-head">
        <b>내레이션</b>
        {n && !stale ? (
          <span className="badge st-ready">길이 {n.duration.toFixed(1)}초</span>
        ) : lines.length ? (
          <span className="badge st-queued">{n ? '대본이 바뀜: 다시 녹음하면 길이가 바뀌어요' : '아직 녹음 안 함'}</span>
        ) : (
          <span className="muted small">대본이 없으면 길이는 AI가 정해요</span>
        )}
        {n && !stale && (
          <span className="muted tiny">
            {engineName[n.engine] ?? n.engine} · {n.voice}
          </span>
        )}
        <span className="grow" />
        <select value={voiceValue} disabled={disabled} onChange={(e) => onNarrator(e.target.value)} title="목소리">
          <option value="">설정의 기본 목소리</option>
          {voices?.edge.length ? (
            <optgroup label="Edge TTS">
              {voices.edge.map((v) => (
                <option key={v.id} value={`edge:${v.id}`}>
                  {v.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {voices?.say.length ? (
            <optgroup label="macOS say">
              {voices.say
                .slice()
                .sort((a, b) => Number(b.lang.startsWith('ko')) - Number(a.lang.startsWith('ko')))
                .map((v) => (
                  <option key={v.id} value={`say:${v.id}`}>
                    {v.label} ({v.lang})
                  </option>
                ))}
            </optgroup>
          ) : null}
          {voices?.elevenlabs.length ? (
            <optgroup label="ElevenLabs">
              {voices.elevenlabs.map((v) => (
                <option key={v.id} value={`elevenlabs:${v.id}`}>
                  {v.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {voiceValue && !voices ? <option value={voiceValue}>{voiceValue}</option> : null}
        </select>
        <button className="btn small" disabled={disabled || busy || !lines.length} onClick={() => record(false)}>
          {busy ? '녹음 중…' : n && !stale ? '다시 듣기' : '녹음해서 길이 정하기'}
        </button>
        {n && !stale && (
          <button className="btn small ghost" disabled={disabled || busy} title="캐시를 쓰지 않고 다시 읽어요" onClick={() => record(true)}>
            새로 녹음
          </button>
        )}
      </div>
      <p className="muted tiny">
        대본을 TTS로 읽은 시간이 그대로 클립 길이가 돼요. 영상 만들기를 누르면 자동으로 녹음하니, 미리 들어 보지 않아도 괜찮아요. 문장마다 효과음을 붙일 수 있어요.
      </p>
      <ErrorNote text={error} />
      {n && !stale && <audio key={`${n.createdAt}-${nonce}`} className="narration-audio" controls preload="none" src={`/api/clips/${clip.id}/narration/audio?v=${nonce}`} />}
      {mixing && <div className="muted tiny">효과음 반영 중…</div>}

      {shownLines.length > 0 && (
        <div className="narration-lines">
          {cuesFor(null).length > 0 && <div className="nline-cues">{cuesFor(null).map(cueRow)}</div>}
          {shownLines.map((l, i) => (
            <div key={i} className={`nline ${l.sceneStart && i > 0 ? 'scene' : ''}`}>
              <div className="row gap">
                <span className="nline-time muted tiny">{Number.isFinite(l.start) ? `${l.start.toFixed(1)}–${l.end.toFixed(1)}` : `${i + 1}.`}</span>
                <span className="nline-text">{l.text}</span>
                {!disabled && (
                  <button className="btn tiny ghost" title="이 문장에 효과음 붙이기" onClick={() => addCue(i)}>
                    + 효과음
                  </button>
                )}
              </div>
              {cuesFor(i).length > 0 && <div className="nline-cues">{cuesFor(i).map(cueRow)}</div>}
            </div>
          ))}
          {orphan.length > 0 && (
            <div className="nline">
              <div className="muted tiny">대본에서 사라진 문장에 붙어 있던 효과음 (지금은 안 나와요)</div>
              <div className="nline-cues">{orphan.map(cueRow)}</div>
            </div>
          )}
        </div>
      )}

      <div className="row gap wrap">
        {!disabled && (
          <button className="btn tiny ghost" onClick={() => addCue(null)}>
            + 시각으로 효과음
          </button>
        )}
        {!disabled && (
          <label className="btn tiny ghost">
            효과음 파일 올리기
            <input type="file" accept="audio/*" multiple hidden onChange={(e) => upload(e.target.files)} />
          </label>
        )}
        {files.map((f) => (
          <span key={f.file} className="chip-file">
            <button className="linklike" onClick={() => play(`file:${f.file}`)}>
              ▶ {f.name}
            </button>
            {!disabled && (
              <button className="linklike danger" title="지우기" onClick={() =>
                  run(async () => {
                    const c = await api<Clip>('DELETE', `/clips/${clip.id}/sfx-files/${encodeURIComponent(f.file)}`);
                    setCues(c.sfx ?? []);
                    onClip(c);
                  })
                }>
                ✕
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}
