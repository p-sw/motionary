// Text to speech for clip narration. Engines:
// - edge: Microsoft Edge neural voices through the `edge-tts` tool (free, no key, needs the internet)
// - say: the macOS built-in voices (offline, Mac only)
// - elevenlabs: the ElevenLabs API, with the user's key
// Each line is recorded to its own WAV (48 kHz mono, silence trimmed) and cached by its inputs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSettings } from '../config.ts';
import { libPath } from '../opuscar.ts';
import { run, runOk } from '../proc.ts';
import { probe } from './ffmpeg.ts';
import type { TtsSettings } from '../../../shared/types.ts';

export type EngineId = 'edge' | 'say' | 'elevenlabs' | 'fake';

export interface Voice {
  engine: EngineId;
  voice: string;
}

const ff = () => getSettings().ffmpegPath || 'ffmpeg';
const isMac = process.platform === 'darwin';
/** Tests and offline demos: a tone as long as the text would take to read. */
const fake = () => !!process.env.MOTIONARY_TTS_FAKE;

/** The engines to try, in order, for the settings and an optional per-clip voice (`engine:voice`). */
export function voiceChain(t: TtsSettings, narrator?: string): Voice[] {
  if (fake()) return [{ engine: 'fake', voice: 'tone' }];
  const edge: Voice = { engine: 'edge', voice: t.edgeVoice || 'ko-KR-SunHiNeural' };
  const say: Voice = { engine: 'say', voice: t.sayVoice || 'Yuna' };
  const eleven: Voice = { engine: 'elevenlabs', voice: t.elevenlabsVoiceId };
  const fallback = isMac ? [edge, say] : [edge];
  let chain: Voice[];
  if (t.engine === 'edge') chain = [edge];
  else if (t.engine === 'say') chain = [say];
  else if (t.engine === 'elevenlabs') chain = [eleven, ...fallback];
  else chain = fallback;
  const m = narrator?.match(/^(edge|say|elevenlabs):(.+)$/);
  if (m) {
    const first: Voice = { engine: m[1] as EngineId, voice: m[2] };
    chain = [first, ...chain.filter((v) => v.engine !== first.engine)];
  }
  return chain;
}

export function lineKey(v: Voice, text: string, rate: number) {
  return crypto.createHash('sha1').update(JSON.stringify([v.engine, v.voice, rate, text])).digest('hex').slice(0, 16);
}

/** Records one line into `out` (WAV). Returns its length in seconds. */
export async function synthLine(v: Voice, text: string, rate: number, out: string, signal?: AbortSignal): Promise<number> {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'motionary-tts-'));
  try {
    let raw: string;
    if (v.engine === 'fake') raw = await synthFake(text, rate, tmp, signal);
    else if (v.engine === 'edge') raw = await synthEdge(v.voice, text, rate, tmp, signal);
    else if (v.engine === 'say') raw = await synthSay(v.voice, text, rate, tmp, signal);
    else raw = await synthEleven(v.voice, text, rate, tmp, signal);
    const part = out + '.part.wav';
    await toTrimmedWav(raw, part, signal);
    let d = (await probe(part)).duration;
    if (!(d > 0.05)) {
      // Trimming ate everything (a very quiet voice): keep it untrimmed.
      await runOk(ff(), ['-hide_banner', '-y', '-i', raw, '-ar', '48000', '-ac', '1', part], { signal });
      d = (await probe(part)).duration;
    }
    if (!(d > 0.05)) throw new Error('TTS가 빈 소리를 돌려줬어요');
    fs.renameSync(part, out);
    return d;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function toTrimmedWav(input: string, out: string, signal?: AbortSignal) {
  const trim = 'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.02';
  await runOk(ff(), ['-hide_banner', '-y', '-i', input, '-af', `${trim},areverse,${trim},areverse`, '-ar', '48000', '-ac', '1', out], { signal });
}

async function synthFake(text: string, rate: number, dir: string, signal?: AbortSignal) {
  const d = (0.3 + text.length * 0.06) / (rate || 1);
  const f = path.join(dir, 'fake.wav');
  await runOk(ff(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `sine=f=220:d=${d.toFixed(3)}`, '-af', 'volume=0.3', f], { signal });
  return f;
}

// ---- Edge ----

let edgeCmd: { key: string; cmd: string[] | null } | null = null;

/** Finds the edge-tts command: the setting, the library's Python env, PATH, or `python3 -m edge_tts`. */
export async function findEdgeTts(): Promise<string[] | null> {
  const t = getSettings().tts;
  const key = `${t.edgeCommand}|${libPath()}`;
  if (edgeCmd?.key === key && edgeCmd.cmd) return edgeCmd.cmd;
  const candidates: string[][] = [];
  if (t.edgeCommand.trim()) candidates.push(t.edgeCommand.trim().split(/\s+/));
  const venv = path.join(libPath(), '.venv', process.platform === 'win32' ? 'Scripts/edge-tts.exe' : 'bin/edge-tts');
  if (fs.existsSync(venv)) candidates.push([venv]);
  candidates.push(['edge-tts']);
  candidates.push([process.platform === 'win32' ? 'python' : 'python3', '-m', 'edge_tts']);
  for (const c of candidates) {
    try {
      const r = await run(c[0], [...c.slice(1), '--help'], { timeoutMs: 20000 });
      if (r.code === 0 && /--voice/.test(r.stdout + r.stderr)) {
        edgeCmd = { key, cmd: c };
        return c;
      }
    } catch {}
  }
  edgeCmd = { key, cmd: null };
  return null;
}

const pct = (rate: number) => `${rate >= 1 ? '+' : '-'}${Math.round(Math.abs(rate - 1) * 100)}%`;

async function synthEdge(voice: string, text: string, rate: number, dir: string, signal?: AbortSignal) {
  const cmd = await findEdgeTts();
  if (!cmd) throw new Error('edge-tts를 찾을 수 없어요. 설정 → lemo-opuscar에서 "음성(TTS) 도구 포함"으로 설치하거나 `pipx install edge-tts`로 설치하세요.');
  const txt = path.join(dir, 'line.txt');
  const mp3 = path.join(dir, 'line.mp3');
  fs.writeFileSync(txt, text);
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await run(cmd[0], [...cmd.slice(1), '--voice', voice, `--rate=${pct(rate)}`, '-f', txt, '--write-media', mp3], { signal, timeoutMs: 60000 });
    if (r.code === 0 && fs.existsSync(mp3) && fs.statSync(mp3).size > 0) return mp3;
    last = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ');
    if (/NoAudioReceived|Invalid voice/i.test(last)) break;
    await new Promise((res) => setTimeout(res, 1200 * (attempt + 1)));
  }
  throw new Error(`Edge TTS 실패 (인터넷 연결이나 목소리 이름 확인): ${last.slice(0, 300)}`);
}

// ---- macOS say ----

async function synthSay(voice: string, text: string, rate: number, dir: string, signal?: AbortSignal) {
  if (!isMac) throw new Error('say는 macOS에서만 쓸 수 있어요');
  const txt = path.join(dir, 'line.txt');
  const aiff = path.join(dir, 'line.aiff');
  fs.writeFileSync(txt, text);
  const args = ['-o', aiff, '-f', txt, '-r', String(Math.round(180 * (rate || 1)))];
  if (voice) args.unshift('-v', voice);
  await runOk('say', args, { signal, timeoutMs: 120000 });
  return aiff;
}

export async function sayVoices(): Promise<{ id: string; label: string; lang: string }[]> {
  if (!isMac) return [];
  try {
    const r = await run('say', ['-v', '?'], { timeoutMs: 10000 });
    return r.stdout
      .split('\n')
      .map((l) => l.match(/^(.+?)\s+([a-z]{2}[_-][A-Z]{2})\s+#/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => ({ id: m[1].trim(), label: m[1].trim(), lang: m[2].replace('-', '_') }));
  } catch {
    return [];
  }
}

// ---- ElevenLabs ----

const ELEVEN = 'https://api.elevenlabs.io/v1';

async function synthEleven(voiceId: string, text: string, rate: number, dir: string, signal?: AbortSignal) {
  const t = getSettings().tts;
  if (!t.elevenlabsApiKey) throw new Error('ElevenLabs API 키가 없어요. 설정에서 넣어 주세요.');
  if (!voiceId) throw new Error('ElevenLabs 목소리를 설정에서 골라 주세요.');
  const body: any = { text, model_id: t.elevenlabsModel || 'eleven_multilingual_v2' };
  if (Math.abs(rate - 1) > 0.01) body.voice_settings = { speed: Math.min(1.2, Math.max(0.7, rate)) };
  const r = await fetch(`${ELEVEN}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': t.elevenlabsApiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw new Error(`ElevenLabs 실패 (${r.status}): ${(await r.text()).slice(0, 300)}`);
  const mp3 = path.join(dir, 'line.mp3');
  fs.writeFileSync(mp3, Buffer.from(await r.arrayBuffer()));
  return mp3;
}

export async function elevenVoices(): Promise<{ id: string; label: string }[]> {
  const key = getSettings().tts.elevenlabsApiKey;
  if (!key) return [];
  const r = await fetch(`${ELEVEN}/voices`, { headers: { 'xi-api-key': key } });
  if (!r.ok) throw new Error(`ElevenLabs 목소리 목록을 못 가져왔어요 (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return (j.voices ?? []).map((v: any) => ({ id: String(v.voice_id), label: `${v.name}${v.labels?.gender ? ` (${v.labels.gender})` : ''}` }));
}
