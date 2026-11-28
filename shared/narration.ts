// Narration helpers shared by the server and the web app: how a script is cut into
// spoken lines, how line timings are laid out, and where sound effects land.

import type { NarrationLine, SfxCue } from './types.ts';

export interface ScriptLine {
  text: string;
  /** First line after a [장면 N] / [Scene N] marker (or the first line of the script). */
  sceneStart: boolean;
}

const SCENE_MARK = /^\s*\[(?:장면|씬|scene|컷|cut)(?=[\s\d\]])[^\]]*\]\s*/i;

/**
 * Cuts a script into the sentences read aloud. `[장면 N]` markers start a scene
 * (a longer pause); any other `[...]` or `(...)` note is direction, not spoken.
 * Blank lines and `#` headings are skipped.
 */
export function splitScript(script: string): ScriptLine[] {
  const out: ScriptLine[] = [];
  let scene = true;
  for (const raw of (script || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (SCENE_MARK.test(line)) {
      scene = true;
      line = line.replace(SCENE_MARK, '');
    }
    line = line
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line) continue;
    for (const s of splitSentences(line)) {
      out.push({ text: s, sceneStart: scene });
      scene = false;
    }
  }
  return out;
}

/** Splits after . ! ? … (and their full-width forms), keeping very short pieces with the next one. */
export function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?。！？…]+(?:[.!?。！？…]+["'”’)]*|$)/g) ?? [text];
  const out: string[] = [];
  let carry = '';
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
    const s = carry ? `${carry} ${p}` : p;
    // "1. " or "Dr." alone is not worth its own line.
    if (s.replace(/[^\p{L}\p{N}]/gu, '').length < 3) carry = s;
    else {
      out.push(s);
      carry = '';
    }
  }
  if (carry) {
    if (out.length) out[out.length - 1] += ` ${carry}`;
    else out.push(carry);
  }
  return out;
}

export const LEAD_IN = 0.4;
export const TAIL = 0.8;

/** Places recorded lines one after another with pauses; returns their times and the total length. */
export function layoutLines(lines: ScriptLine[], durations: number[], gap: number, sceneGap: number): { lines: NarrationLine[]; duration: number } {
  let t = LEAD_IN;
  const out: NarrationLine[] = [];
  lines.forEach((l, i) => {
    if (i > 0) t += l.sceneStart ? sceneGap : gap;
    const d = Math.max(0.05, durations[i] ?? 0);
    out.push({ index: i, text: l.text, start: r3(t), end: r3(t + d), ...(l.sceneStart ? { sceneStart: true } : {}) });
    t += d;
  });
  return { lines: out, duration: r3(out.length ? t + TAIL : 0) };
}

/** Where a cue plays, in seconds from the clip start (null if its line no longer exists). */
export function cueTime(c: SfxCue, lines: NarrationLine[]): number | null {
  if (c.line == null) return Math.max(0, c.offset);
  const l = lines[c.line];
  if (!l) return null;
  return Math.max(0, l.start + c.offset);
}

export interface BuiltinSfx {
  id: string;
  label: string;
}

/** Sound effects Motionary synthesizes with ffmpeg (no sample files or licences needed). */
export const BUILTIN_SFX: BuiltinSfx[] = [
  { id: 'whoosh', label: '휙 (전환)' },
  { id: 'pop', label: '뿅 (등장)' },
  { id: 'ding', label: '띵 (알림)' },
  { id: 'click', label: '딸깍' },
  { id: 'tick', label: '똑딱' },
  { id: 'shutter', label: '찰칵 (셔터)' },
  { id: 'boom', label: '쿵 (강조)' },
  { id: 'riser', label: '상승음 (긴장)' },
  { id: 'sparkle', label: '반짝' },
];

export function sfxLabel(sound: string, files: { file: string; name: string }[] = []): string {
  if (sound.startsWith('builtin:')) return BUILTIN_SFX.find((b) => `builtin:${b.id}` === sound)?.label ?? sound.slice(8);
  if (sound.startsWith('file:')) return files.find((f) => `file:${f.file}` === sound)?.name ?? sound.slice(5);
  return sound;
}

export const EDGE_KO_VOICES = [
  { id: 'ko-KR-SunHiNeural', label: '선히 (여성)' },
  { id: 'ko-KR-InJoonNeural', label: '인준 (남성)' },
  { id: 'ko-KR-HyunsuMultilingualNeural', label: '현수 (남성, 다국어)' },
];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
