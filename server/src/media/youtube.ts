import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from '../config.ts';
import { runOk } from '../proc.ts';

export function isYoutubeUrl(u: string) {
  try {
    const h = new URL(u).hostname.replace(/^www\.|^m\./, '');
    return ['youtube.com', 'youtu.be', 'music.youtube.com', 'youtube-nocookie.com'].includes(h);
  } catch {
    return false;
  }
}

export interface Downloaded {
  video: string;
  title: string;
  subtitles: string | null;
  description: string;
}

export interface DownloadProgress {
  percent: number;
  /** e.g. "12.34MiB" */
  size?: string;
  /** e.g. "2.01MiB/s" */
  speed?: string;
  /** e.g. "00:05" */
  eta?: string;
}

/** Reads a yt-dlp `[download]  45.3% of ~ 12.34MiB at 2.01MiB/s ETA 00:05` line. */
export function parseYtDlpProgress(line: string): DownloadProgress | null {
  const m = line.match(/^\[download\]\s+([\d.]+)%(?:\s+of\s+~?\s*(\S+))?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/);
  if (!m) return null;
  const percent = Number(m[1]);
  if (!Number.isFinite(percent)) return null;
  const known = (v?: string) => (v && !/unknown/i.test(v) ? v : undefined);
  return { percent, size: known(m[2]), speed: known(m[3]), eta: known(m[4]) };
}

/** yt-dlp `--download-sections` value for [start, end) seconds, e.g. "*179-209". */
export function sectionArg(start: number, end: number) {
  const f = (v: number) => String(Math.round(v * 1000) / 1000);
  return `*${f(Math.max(0, start))}-${f(end)}`;
}

/**
 * Downloads the video (≤720p), its info and its subtitles with yt-dlp.
 * With `section`, only that part of the video is fetched (cut on exact frames);
 * subtitles keep the full video's timing.
 */
export async function downloadYoutube(
  url: string,
  dir: string,
  onLine: (l: string) => void,
  signal?: AbortSignal,
  onProgress?: (p: DownloadProgress & { part: number }) => void,
  section?: { start: number; end: number },
): Promise<Downloaded> {
  fs.mkdirSync(dir, { recursive: true });
  const ffmpegDir = path.dirname(getSettings().ffmpegPath);
  const args = [
    '--no-playlist',
    '--newline',
    '-f',
    'bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b',
    '--merge-output-format',
    'mp4',
    '-o',
    'source.%(ext)s',
    '--write-info-json',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    'ko.*,en.*,ja.*',
    '--convert-subs',
    'srt',
    '--ignore-errors',
  ];
  if (ffmpegDir && ffmpegDir !== '.') args.push('--ffmpeg-location', ffmpegDir);
  if (section) args.push('--download-sections', sectionArg(section.start, section.end), '--force-keyframes-at-cuts');
  args.push(url);
  // yt-dlp fetches video and audio one after the other; each "Destination:" starts a new part.
  let part = 0;
  const handle = (l: string) => {
    if (/^\[download\] Destination:/.test(l)) part++;
    const p = parseYtDlpProgress(l);
    if (!p) return onLine(l);
    onProgress?.({ ...p, part: Math.max(1, part) });
    if (p.percent >= 100) onLine(l); // keep the log readable: only the finished line of each part
  };
  await runOk(getSettings().ytDlpPath || 'yt-dlp', args, { cwd: dir, signal, onLine: handle });
  const files = fs.readdirSync(dir);
  const video = files.find((f) => /^source\.(mp4|mkv|webm|mov)$/.test(f));
  if (!video) throw new Error('영상을 내려받지 못했습니다');
  let title = url;
  let description = '';
  const info = files.find((f) => f.endsWith('.info.json'));
  if (info) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, info), 'utf8'));
      title = j.title || title;
      description = String(j.description || '').slice(0, 2000);
    } catch {}
  }
  const subs = files.filter((f) => f.endsWith('.srt'));
  const pick = subs.find((f) => /\.ko[.-]/.test(f)) ?? subs.find((f) => /\.en[.-]/.test(f)) ?? subs[0];
  return { video: path.join(dir, video), title, subtitles: pick ? path.join(dir, pick) : null, description };
}

export interface Cue {
  start: number;
  end: number;
  text: string;
}

export function parseSrt(src: string): Cue[] {
  const out: Cue[] = [];
  const toSec = (s: string) => {
    const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : NaN;
  };
  for (const block of src.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean);
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    const text = lines
      .slice(ti + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    const start = toSec(a);
    const end = toSec(b);
    if (!text || !Number.isFinite(start)) continue;
    // Auto-captions repeat the previous line; keep only what's new.
    const prev = out[out.length - 1];
    if (prev && prev.text === text) {
      prev.end = end;
      continue;
    }
    out.push({ start, end, text });
  }
  return out;
}

export function transcriptFor(cues: Cue[], start: number, end: number): string {
  const words: string[] = [];
  for (const c of cues) {
    if (c.end <= start || c.start >= end) continue;
    if (words[words.length - 1] !== c.text) words.push(c.text);
  }
  return words.join(' ').slice(0, 1200);
}
