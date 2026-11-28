// A clip's narration: Motionary records the script with TTS before the agent starts,
// so the clip's length is the narration's length, then mixes the narration and the
// sound effects onto the agent's render.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSettings } from '../config.ts';
import { db, newId, now } from '../store.ts';
import { runOk } from '../proc.ts';
import { probe } from '../media/ffmpeg.ts';
import { projectDir } from './clip.ts';
import { builtinSfx } from '../media/sfx.ts';
import { lineKey, synthLine, voiceChain, type Voice } from '../media/tts.ts';
import { cueTime, layoutLines, sfxLabel, splitScript } from '../../../shared/narration.ts';
import type { Clip, Narration, SfxCue } from '../../../shared/types.ts';

const ff = () => getSettings().ffmpegPath || 'ffmpeg';

export interface NarrationCtx {
  log?: (text: string) => void;
  signal?: AbortSignal;
}

export const narrationDir = (clipId: string) => path.join(projectDir(clipId), 'narration');
export const voiceFile = (clipId: string) => path.join(narrationDir(clipId), 'narration.wav');
export const mixFile = (clipId: string) => path.join(narrationDir(clipId), 'mix.wav');
export const sfxUploadDir = (clipId: string) => path.join(projectDir(clipId), 'assets', 'sfx');

function narrationKey(c: Clip, primary: Voice) {
  const t = getSettings().tts;
  const lines = splitScript(c.script);
  return crypto
    .createHash('sha1')
    .update(JSON.stringify([lines, primary, t.rate, t.gap, t.sceneGap]))
    .digest('hex')
    .slice(0, 16);
}

/** True when the saved narration no longer matches the script or the voice settings. */
export function narrationStale(c: Clip): boolean {
  const lines = splitScript(c.script);
  if (!lines.length) return !!c.narration;
  if (!c.narration) return true;
  const chain = voiceChain(getSettings().tts, c.settings.narrator);
  return c.narration.key !== narrationKey(c, chain[0]) || !fs.existsSync(voiceFile(c.id));
}

const inflight = new Map<string, Promise<Clip>>();

/**
 * Records the narration if it is missing or out of date, then rebuilds the preview mix.
 * Returns the updated clip. An empty script clears the narration.
 */
export function ensureNarration(clipId: string, ctx: NarrationCtx = {}, force = false): Promise<Clip> {
  const prev = inflight.get(clipId);
  if (prev) return prev;
  const p = doEnsure(clipId, ctx, force).finally(() => inflight.delete(clipId));
  inflight.set(clipId, p);
  return p;
}

async function doEnsure(clipId: string, ctx: NarrationCtx, force: boolean): Promise<Clip> {
  const log = ctx.log ?? (() => {});
  let c = db.clips.must(clipId);
  const lines = splitScript(c.script);
  const dir = narrationDir(clipId);
  if (!lines.length) {
    fs.rmSync(voiceFile(clipId), { force: true });
    c = db.clips.update(clipId, (v) => (v.narration = null));
    await buildMix(c, ctx).catch(() => {});
    return db.clips.must(clipId);
  }
  const t = getSettings().tts;
  const chain = voiceChain(t, c.settings.narrator);
  const key = narrationKey(c, chain[0]);
  if (!force && c.narration?.key === key && fs.existsSync(voiceFile(clipId))) {
    await buildMix(c, ctx);
    return db.clips.must(clipId);
  }
  const cache = path.join(dir, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  const errors: string[] = [];
  for (const v of chain) {
    try {
      log(`내레이션 녹음: ${engineLabel(v.engine)} · ${v.voice || '기본 목소리'} · ${lines.length}문장`);
      const files: string[] = [];
      const durs: number[] = [];
      for (const l of lines) {
        ctx.signal?.throwIfAborted();
        const f = path.join(cache, `${lineKey(v, l.text, t.rate)}.wav`);
        if (force || !fs.existsSync(f)) await synthLine(v, l.text, t.rate, f, ctx.signal);
        files.push(f);
        durs.push((await probe(f)).duration);
      }
      const lay = layoutLines(lines, durs, t.gap, t.sceneGap);
      await placeClips(
        files.map((f, i) => ({ file: f, at: lay.lines[i].start, volume: 1 })),
        lay.duration,
        voiceFile(clipId),
        ctx.signal,
      );
      const n: Narration = { key, engine: v.engine, voice: v.voice, duration: lay.duration, lines: lay.lines, createdAt: now() };
      c = db.clips.update(clipId, (x) => (x.narration = n));
      log(`내레이션 ${n.duration.toFixed(1)}초 (${engineLabel(v.engine)})`);
      await buildMix(c, ctx);
      pruneCache(cache, new Set(files.map((f) => path.basename(f))));
      return db.clips.must(clipId);
    } catch (e: any) {
      if (ctx.signal?.aborted) throw e;
      const msg = String(e?.message || e);
      errors.push(`${engineLabel(v.engine)}: ${msg}`);
      log(`${engineLabel(v.engine)}로 읽지 못했어요: ${msg.split('\n')[0]}`);
    }
  }
  throw new Error(`내레이션을 만들지 못했어요.\n${errors.join('\n')}`);
}

export const engineLabel = (e: string) => ({ edge: 'Edge TTS', say: 'macOS say', elevenlabs: 'ElevenLabs', fake: '테스트 음' })[e] ?? e;

/** Keeps the cache to the lines in use plus a few hundred recent ones. */
function pruneCache(dir: string, keep: Set<string>) {
  try {
    const all = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.wav') && !keep.has(f))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const x of all.slice(300)) fs.rmSync(path.join(dir, x.f), { force: true });
  } catch {}
}

interface Placed {
  file: string;
  at: number;
  volume: number;
}

/** Mixes sounds at their times into one 48 kHz stereo WAV exactly `duration` long. */
async function placeClips(items: Placed[], duration: number, out: string, signal?: AbortSignal) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const part = out + '.part.wav';
  const args = ['-hide_banner', '-y', '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo'];
  const f: string[] = [];
  items.forEach((it, i) => {
    args.push('-i', it.file);
    const ms = Math.max(0, Math.round(it.at * 1000));
    f.push(`[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${it.volume.toFixed(3)},adelay=${ms}|${ms}[s${i}]`);
  });
  const ins = ['[0:a]', ...items.map((_, i) => `[s${i}]`)].join('');
  f.push(`${ins}amix=inputs=${items.length + 1}:normalize=0:duration=first,atrim=0:${duration.toFixed(3)}[a]`);
  args.push('-filter_complex', f.join(';'), '-map', '[a]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', part);
  await runOk(ff(), args, { signal });
  fs.renameSync(part, out);
}

/** The file a cue plays. */
export async function cueFile(c: Clip, sound: string): Promise<string | null> {
  if (sound.startsWith('builtin:')) return builtinSfx(sound.slice(8));
  if (sound.startsWith('file:')) {
    const f = path.join(sfxUploadDir(c.id), path.basename(sound.slice(5)));
    return fs.existsSync(f) ? f : null;
  }
  return null;
}

/** Cues with their times, dropping ones whose line or file is gone. */
export async function resolvedCues(c: Clip, duration: number) {
  const lines = c.narration?.lines ?? [];
  const out: { cue: SfxCue; time: number; file: string }[] = [];
  for (const cue of c.sfx ?? []) {
    const time = cueTime(cue, lines);
    if (time == null || time >= duration) continue;
    const file = await cueFile(c, cue.sound);
    if (file) out.push({ cue, time, file });
  }
  return out;
}

/**
 * The audio Motionary lays over the agent's render: the narration (when the clip has
 * voice on) and the sound effects. Also rewrites narration/narration.json for the agent.
 * Returns null when there is nothing to add.
 */
export async function buildMix(c: Clip, ctx: NarrationCtx = {}, duration?: number): Promise<string | null> {
  const D = duration ?? c.narration?.duration ?? 0;
  const cues = D > 0 ? await resolvedCues(c, D) : [];
  writeTimingFile(c, cues.map((x) => ({ time: x.time, sound: sfxLabel(x.cue.sound, c.sfxFiles) })));
  const items: Placed[] = [];
  if (c.settings.voice && c.narration && fs.existsSync(voiceFile(c.id))) items.push({ file: voiceFile(c.id), at: 0, volume: 1 });
  for (const x of cues) items.push({ file: x.file, at: x.time, volume: Math.min(2, Math.max(0, x.cue.volume ?? 1)) });
  const out = mixFile(c.id);
  if (!items.length || !(D > 0)) {
    fs.rmSync(out, { force: true });
    return null;
  }
  await placeClips(items, D, out, ctx.signal);
  return out;
}

function writeTimingFile(c: Clip, sfx: { time: number; sound: string }[]) {
  const dir = narrationDir(c.id);
  fs.mkdirSync(dir, { recursive: true });
  const n = c.narration;
  const j = {
    duration: n?.duration ?? null,
    voiceInClip: !!c.settings.voice,
    lines: (n?.lines ?? []).map((l) => ({ start: l.start, end: l.end, text: l.text, ...(l.sceneStart ? { sceneStart: true } : {}) })),
    soundEffects: sfx.map((s) => ({ time: Math.round(s.time * 1000) / 1000, sound: s.sound })),
  };
  fs.writeFileSync(path.join(dir, 'narration.json'), JSON.stringify(j, null, 2));
}

/**
 * Lays the mix over a render and fits the picture to the narration: a short render
 * holds its last frame, a long one is cut. The render's own audio (music) stays under it.
 */
export async function muxClip(c: Clip, raw: string, out: string, ctx: NarrationCtx = {}) {
  const log = ctx.log ?? (() => {});
  const info = await probe(raw);
  const D = c.narration?.duration ?? info.duration;
  const mix = await buildMix(c, ctx, D);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (!mix && Math.abs(info.duration - D) < 0.05) {
    fs.copyFileSync(raw, out);
    return;
  }
  const short = info.duration < D - 0.02;
  if (Math.abs(info.duration - D) > 0.1) log(`렌더 길이 ${info.duration.toFixed(2)}초를 내레이션 길이 ${D.toFixed(2)}초에 맞춰요 (${short ? '마지막 프레임 유지' : '뒤를 잘라냄'})`);
  const args = ['-hide_banner', '-y', '-i', raw];
  if (mix) args.push('-i', mix);
  const f: string[] = [];
  let vmap = '0:v:0';
  if (short) {
    f.push(`[0:v]tpad=stop_mode=clone:stop_duration=${(D - info.duration + 0.1).toFixed(3)}[v]`);
    vmap = '[v]';
  }
  let amap: string | null = null;
  if (mix && info.hasAudio) {
    f.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,apad[bed];[1:a]apad[nar];[bed][nar]amix=inputs=2:normalize=0:duration=longest[a]`);
    amap = '[a]';
  } else if (mix) amap = '1:a:0';
  else if (info.hasAudio) {
    f.push('[0:a]apad[a]');
    amap = '[a]';
  }
  if (f.length) args.push('-filter_complex', f.join(';'));
  args.push('-map', vmap);
  if (amap) args.push('-map', amap);
  args.push('-t', D.toFixed(3));
  if (short) args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
  else args.push('-c:v', 'copy');
  if (amap) args.push('-c:a', 'aac', '-b:a', '192k');
  args.push('-movflags', '+faststart', out);
  await runOk(ff(), args, { signal: ctx.signal });
}

export function cleanCues(input: unknown): SfxCue[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((x: any) => ({
      id: String(x?.id || newId('s')),
      sound: String(x?.sound ?? ''),
      line: x?.line == null || x.line === '' ? null : Math.max(0, Math.floor(Number(x.line))),
      offset: Number(x?.offset) || 0,
      volume: Math.min(2, Math.max(0, x?.volume == null ? 1 : Number(x.volume) || 0)),
    }))
    .filter((c) => /^(builtin|file):.+/.test(c.sound) && (c.line == null || Number.isFinite(c.line)))
    .slice(0, 200);
}
