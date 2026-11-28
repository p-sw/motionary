// A clip's rows (segments): each has its own photos, script and techniques. The
// narration script is built from them, one [장면 N] per row, so the narration,
// sound effects and the agent's brief all see the rows as scenes.

import { splitScript } from './narration.ts';
import type { Clip, ClipSegment, NarrationLine } from './types.ts';

export const newSegmentId = () => 'g' + Math.random().toString(36).slice(2, 10);

export const emptySegment = (): ClipSegment => ({ id: newSegmentId(), photos: [], script: '', techniqueIds: [] });

/** The clip's rows; an older clip without rows reads as one row holding everything. */
export function clipSegments(c: Pick<Clip, 'segments' | 'script' | 'photos' | 'techniqueIds'>): ClipSegment[] {
  if (c.segments?.length) return c.segments;
  return [{ id: 'g1', photos: c.photos.map((p) => p.file), script: c.script, techniqueIds: c.techniqueIds.slice() }];
}

/** The narration script for the rows: a [장면 N] line, then the row's text. Empty rows are skipped. */
export function segmentsScript(segs: ClipSegment[]): string {
  return segs
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s.script.trim())
    .map(({ s, i }) => `[장면 ${i + 1}]\n${s.script.trim()}`)
    .join('\n\n');
}

/** Every technique used by the rows, first use first, no repeats. */
export function segmentsTechniques(segs: ClipSegment[]): string[] {
  const out: string[] = [];
  for (const s of segs) for (const id of s.techniqueIds) if (!out.includes(id)) out.push(id);
  return out;
}

/** For each row, the narration lines it owns: [from, to) indexes into splitScript(segmentsScript(segs)). */
export function segmentLineRanges(segs: ClipSegment[]): { from: number; to: number }[] {
  let at = 0;
  return segs.map((s) => {
    const n = s.script.trim() ? splitScript(s.script).length : 0;
    const r = { from: at, to: at + n };
    at += n;
    return r;
  });
}

/** Where each row plays in the recorded narration (null for a row with no spoken text). */
export function segmentTimes(segs: ClipSegment[], lines: NarrationLine[]): ({ start: number; end: number } | null)[] {
  return segmentLineRanges(segs).map((r) => {
    if (r.to <= r.from || !lines[r.from] || !lines[r.to - 1]) return null;
    return { start: lines[r.from].start, end: lines[r.to - 1].end };
  });
}
