import type { LayoutEntry, Transition, TimeNote } from './types.ts';

export interface LayoutInput {
  itemId: string;
  clipId: string;
  version: number;
  /** Full length of the clip version, in seconds. */
  clipDuration: number;
  trimStart: number;
  trimEnd: number | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The part of a clip an item uses, clamped to the clip. */
export function usedRange(i: LayoutInput): { a: number; b: number } {
  const a = clamp(i.trimStart || 0, 0, Math.max(0, i.clipDuration - 0.1));
  const b = clamp(i.trimEnd ?? i.clipDuration, a + 0.1, i.clipDuration);
  return { a, b };
}

/**
 * A crossfade can't be longer than either side; it is clamped to just under
 * half of the shorter neighbour so three clips never overlap at once.
 */
export function effectiveTransition(t: Transition | undefined, left: number, right: number): Transition {
  if (!t || t.type === 'cut' || t.duration <= 0) return { type: 'cut', duration: 0 };
  const max = Math.max(0, Math.min(left, right) / 2 - 0.05);
  return { type: t.type, duration: clamp(t.duration, 0, max) };
}

/** Where each item lands in the merged video. Crossfades overlap; fades and cuts don't. */
export function computeLayout(inputs: LayoutInput[], transitions: Transition[]): LayoutEntry[] {
  const out: LayoutEntry[] = [];
  let cursor = 0;
  inputs.forEach((inp, idx) => {
    const { a, b } = usedRange(inp);
    const len = b - a;
    if (idx > 0) {
      const prev = out[idx - 1];
      const tr = effectiveTransition(transitions[idx - 1], prev.end - prev.start, len);
      if (tr.type === 'crossfade') cursor -= tr.duration;
    }
    out.push({ itemId: inp.itemId, clipId: inp.clipId, version: inp.version, start: cursor, end: cursor + len, trimStart: a, trimEnd: b });
    cursor += len;
  });
  return out;
}

export function layoutDuration(layout: LayoutEntry[]): number {
  return layout.reduce((m, e) => Math.max(m, e.end), 0);
}

/**
 * Which item a moment of the merged video belongs to, and the matching time
 * inside that clip. In a crossfade the incoming clip wins after the midpoint.
 */
export function locate(layout: LayoutEntry[], t: number): { entry: LayoutEntry; index: number; local: number } | null {
  if (!layout.length) return null;
  let best = -1;
  for (let i = 0; i < layout.length; i++) {
    const e = layout[i];
    if (t >= e.start && t <= e.end) {
      if (best === -1) best = i;
      else {
        const p = layout[best];
        const mid = (p.end + e.start) / 2;
        if (t >= mid) best = i;
      }
    }
  }
  if (best === -1) best = t < layout[0].start ? 0 : layout.length - 1;
  const entry = layout[best];
  const local = clamp(entry.trimStart + (t - entry.start), entry.trimStart, entry.trimEnd);
  return { entry, index: best, local };
}

/** Group sequence notes by the clip they fall in, converted to clip time. */
export function routeNotes(layout: LayoutEntry[], notes: TimeNote[]) {
  const perClip = new Map<string, { clipId: string; itemIds: Set<string>; notes: TimeNote[] }>();
  const sequenceNotes: TimeNote[] = [];
  for (const n of notes) {
    if (n.scope === 'sequence') {
      sequenceNotes.push(n);
      continue;
    }
    const hit = locate(layout, n.start);
    if (!hit) {
      sequenceNotes.push(n);
      continue;
    }
    const startLocal = hit.local;
    let endLocal: number | null = null;
    if (n.end != null && n.end > n.start) {
      endLocal = clamp(hit.entry.trimStart + (n.end - hit.entry.start), startLocal, hit.entry.trimEnd);
    }
    const g = perClip.get(hit.entry.clipId) ?? { clipId: hit.entry.clipId, itemIds: new Set(), notes: [] };
    g.itemIds.add(hit.entry.itemId);
    g.notes.push({ ...n, start: round2(startLocal), end: endLocal == null ? null : round2(endLocal), scope: 'clip' });
    perClip.set(hit.entry.clipId, g);
  }
  return { perClip: [...perClip.values()], sequenceNotes };
}

export const round2 = (v: number) => Math.round(v * 100) / 100;

export function fmtTime(sec: number, withFrac = true): string {
  if (!Number.isFinite(sec)) sec = 0;
  const neg = sec < 0;
  sec = Math.abs(sec);
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const ss = withFrac ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${neg ? '-' : ''}${m}:${ss}`;
}

/** Parses "1:23.4", "83.4", "1:02:03" into seconds; NaN if not a time. */
export function parseTime(s: string): number {
  const parts = s.trim().split(':');
  if (!parts.length || parts.some((p) => p === '' || isNaN(Number(p)))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}
