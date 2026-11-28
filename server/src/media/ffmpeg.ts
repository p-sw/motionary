import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from '../config.ts';
import { run, runOk } from '../proc.ts';

const ff = () => getSettings().ffmpegPath || 'ffmpeg';
const fp = () => getSettings().ffprobePath || 'ffprobe';

export interface Probe {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function probe(file: string): Promise<Probe> {
  const r = await runOk(fp(), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,duration', '-of', 'json', file]);
  const j = JSON.parse(r.stdout);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === 'video');
  const a = (j.streams ?? []).find((s: any) => s.codec_type === 'audio');
  const [n, d] = String(v?.r_frame_rate ?? '24/1').split('/').map(Number);
  const duration = Number(j.format?.duration ?? v?.duration ?? 0);
  return { duration, width: v?.width ?? 0, height: v?.height ?? 0, fps: d ? n / d : n || 24, hasAudio: !!a };
}

/** Times (seconds) where the picture changes enough to count as a cut. */
/** Reads the seconds processed from an ffmpeg `-progress` line (out_time_us / out_time_ms / out_time). */
export function parseFfmpegProgressTime(line: string): number | null {
  let m = line.match(/^out_time_(?:us|ms)=(\d+)/);
  if (m) return Number(m[1]) / 1e6; // both keys are microseconds in practice
  m = line.match(/^out_time=(\d+):(\d+):([\d.]+)/);
  if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  return null;
}

export async function detectCuts(file: string, threshold: number, signal?: AbortSignal, onTime?: (sec: number) => void): Promise<number[]> {
  const r = await run(
    ff(),
    ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-i', file, '-an', '-sn', '-vf', `scale=320:-2,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'],
    {
      signal,
      onLine: onTime
        ? (l, stream) => {
            if (stream !== 'stdout') return;
            const t = parseFfmpegProgressTime(l);
            if (t != null && Number.isFinite(t)) onTime(t);
          }
        : undefined,
    },
  );
  if (r.code !== 0) throw new Error('장면 감지 실패: ' + r.stderr.split('\n').slice(-5).join('\n'));
  return parseShowinfoTimes(r.stderr);
}

export function parseShowinfoTimes(stderr: string): number[] {
  const out: number[] = [];
  for (const m of stderr.matchAll(/pts_time:\s*([0-9.]+)/g)) out.push(Number(m[1]));
  return out.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
}

/**
 * Turns cut times into scenes: drops scenes shorter than minLen into their
 * neighbour, then merges the shortest pairs until at most maxScenes remain.
 */
export function buildScenes(cuts: number[], duration: number, minLen = 1.2, maxScenes = 30): { start: number; end: number }[] {
  const bounds = [0, ...cuts.filter((t) => t > 0.05 && t < duration - 0.05), duration];
  let scenes = [] as { start: number; end: number }[];
  for (let i = 0; i < bounds.length - 1; i++) scenes.push({ start: bounds[i], end: bounds[i + 1] });
  const merged: { start: number; end: number }[] = [];
  for (const s of scenes) {
    const last = merged[merged.length - 1];
    if (last && (s.end - s.start < minLen || last.end - last.start < minLen)) last.end = s.end;
    else merged.push({ ...s });
  }
  scenes = merged;
  while (scenes.length > Math.max(1, maxScenes)) {
    let bi = 0;
    let best = Infinity;
    for (let i = 0; i < scenes.length - 1; i++) {
      const len = scenes[i + 1].end - scenes[i].start;
      if (len < best) {
        best = len;
        bi = i;
      }
    }
    scenes.splice(bi, 2, { start: scenes[bi].start, end: scenes[bi + 1].end });
  }
  return scenes.map((s) => ({ start: r3(s.start), end: r3(s.end) }));
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Cuts [start, end) into slices of `interval` seconds. A last slice shorter
 * than half an interval joins the one before it.
 */
export function fixedSlices(start: number, end: number, interval: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  if (!(end > start) || !(interval > 0)) return out;
  for (let t = start; t < end - 1e-6; t += interval) out.push({ start: t, end: Math.min(end, t + interval) });
  const last = out[out.length - 1];
  if (out.length > 1 && last.end - last.start < interval / 2) {
    out.pop();
    out[out.length - 1].end = last.end;
  }
  return out.map((s) => ({ start: r3(s.start), end: r3(s.end) }));
}

export async function frameAt(file: string, t: number, out: string, width = 640) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await runOk(ff(), ['-hide_banner', '-y', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', out]);
  return out;
}

/** Three frames of a scene side by side, so an agent sees how it moves. */
export async function sceneStrip(file: string, start: number, end: number, out: string, signal?: AbortSignal) {
  const len = end - start;
  const ts = [0.15, 0.5, 0.85].map((f) => start + len * f);
  const args = ['-hide_banner', '-y'];
  for (const t of ts) args.push('-ss', t.toFixed(3), '-i', file);
  args.push(
    '-filter_complex',
    ts.map((_, i) => `[${i}:v]scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[v${i}]`).join(';') +
      `;${ts.map((_, i) => `[v${i}]`).join('')}hstack=inputs=${ts.length}[o]`,
    '-map',
    '[o]',
    '-frames:v',
    '1',
    '-q:v',
    '4',
    out,
  );
  await runOk(ff(), args, { signal });
  return out;
}

/** A small silent preview of a scene for the library cards. */
export async function scenePreview(file: string, start: number, end: number, out: string, signal?: AbortSignal) {
  const len = Math.min(8, Math.max(0.5, end - start));
  await runOk(
    ff(),
    ['-hide_banner', '-y', '-ss', String(start), '-t', String(len), '-i', file, '-an', '-vf', 'scale=480:-2,fps=24', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out],
    { signal },
  );
  return out;
}

export interface NormalizeOpts {
  width: number;
  height: number;
  fps: number;
  trimStart: number;
  trimEnd: number;
  fadeIn?: number;
  fadeOut?: number;
}

/** Re-encodes a piece of a clip to the sequence's size, rate and audio layout. */
export async function normalizeClip(input: string, out: string, o: NormalizeOpts, signal?: AbortSignal) {
  const p = await probe(input);
  const len = Math.max(0.1, o.trimEnd - o.trimStart);
  const vf = [
    `scale=${o.width}:${o.height}:force_original_aspect_ratio=decrease`,
    `pad=${o.width}:${o.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
    `fps=${o.fps}`,
    'format=yuv420p',
  ];
  const af = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
  if (o.fadeIn && o.fadeIn > 0) {
    vf.push(`fade=t=in:st=0:d=${o.fadeIn}`);
    af.push(`afade=t=in:st=0:d=${o.fadeIn}`);
  }
  if (o.fadeOut && o.fadeOut > 0) {
    vf.push(`fade=t=out:st=${Math.max(0, len - o.fadeOut)}:d=${o.fadeOut}`);
    af.push(`afade=t=out:st=${Math.max(0, len - o.fadeOut)}:d=${o.fadeOut}`);
  }
  const args = ['-hide_banner', '-y', '-ss', String(o.trimStart), '-t', String(len), '-i', input];
  if (!p.hasAudio) args.push('-f', 'lavfi', '-t', String(len), '-i', 'anullsrc=r=48000:cl=stereo');
  args.push(
    '-filter_complex',
    `[0:v]${vf.join(',')}[v];[${p.hasAudio ? '0:a' : '1:a'}]${af.join(',')},apad,atrim=0:${len}[a]`,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    String(len),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    out,
  );
  await runOk(ff(), args, { signal });
}

export interface JoinPart {
  file: string;
  duration: number;
}

/**
 * Joins normalized parts. joins[i] is the crossfade length between part i and
 * i+1 (0 = straight join; fades are already baked into the parts).
 */
export async function joinParts(parts: JoinPart[], joins: number[], out: string, signal?: AbortSignal) {
  if (!parts.length) throw new Error('합칠 클립이 없습니다');
  const args = ['-hide_banner', '-y'];
  for (const p of parts) args.push('-i', p.file);
  const f: string[] = [];
  let v = '[0:v]';
  let a = '[0:a]';
  let acc = parts[0].duration;
  for (let i = 1; i < parts.length; i++) {
    const d = joins[i - 1] ?? 0;
    const vo = `[v${i}]`;
    const ao = `[a${i}]`;
    if (d > 0) {
      f.push(`${v}[${i}:v]xfade=transition=fade:duration=${d}:offset=${Math.max(0, acc - d).toFixed(3)}${vo}`);
      f.push(`${a}[${i}:a]acrossfade=d=${d}:c1=tri:c2=tri${ao}`);
      acc += parts[i].duration - d;
    } else {
      f.push(`${v}${a}[${i}:v][${i}:a]concat=n=2:v=1:a=1${vo}${ao}`);
      acc += parts[i].duration;
    }
    v = vo;
    a = ao;
  }
  if (parts.length === 1) f.push('[0:v]null[vout]', '[0:a]anull[aout]');
  else f.push(`${v}null[vout]`, `${a}anull[aout]`);
  args.push(
    '-filter_complex',
    f.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    out,
  );
  await runOk(ff(), args, { signal });
}

export async function toolVersion(cmd: string, args = ['-version']): Promise<string | null> {
  try {
    const r = await run(cmd, args, { timeoutMs: 15000 });
    if (r.code !== 0) return null;
    return (r.stdout || r.stderr).split('\n')[0].trim();
  } catch {
    return null;
  }
}
