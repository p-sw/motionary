// Built-in sound effects, synthesized once with ffmpeg and kept in data/sfx/.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getSettings } from '../config.ts';
import { runOk } from '../proc.ts';
import { BUILTIN_SFX } from '../../../shared/narration.ts';

const ff = () => getSettings().ffmpegPath || 'ffmpeg';
export const sfxDir = path.join(DATA_DIR, 'sfx');

/** lavfi source and filter for each built-in effect. Bump VERSION when a recipe changes. */
const VERSION = 1;
const RECIPES: Record<string, { src: string; af: string }> = {
  whoosh: {
    src: 'anoisesrc=d=0.9:c=pink:a=0.9:r=48000',
    af: 'highpass=f=300,lowpass=f=2800,afade=t=in:d=0.45:curve=qsin,afade=t=out:st=0.45:d=0.45:curve=qsin,volume=3.2',
  },
  pop: {
    src: "aevalsrc='sin(2*PI*(420*t+2600*t*t))':d=0.14:s=48000",
    af: 'afade=t=in:d=0.004,afade=t=out:st=0.01:d=0.13:curve=exp,volume=0.8',
  },
  ding: {
    src: "aevalsrc='0.6*sin(2*PI*1318*t)+0.3*sin(2*PI*2637*t)+0.1*sin(2*PI*3955*t)':d=1.4:s=48000",
    af: 'afade=t=in:d=0.003,afade=t=out:st=0.02:d=1.38:curve=exp,volume=0.8',
  },
  click: {
    src: "aevalsrc='sin(2*PI*1800*t)*exp(-t*160)':d=0.05:s=48000",
    af: 'highpass=f=600,volume=0.7',
  },
  tick: {
    src: "aevalsrc='sin(2*PI*3200*t)*exp(-t*300)':d=0.04:s=48000",
    af: 'volume=1.0',
  },
  shutter: {
    src: 'anoisesrc=d=0.16:c=white:a=0.9:r=48000',
    af: "highpass=f=1500,volume='if(lt(t,0.03),1,if(lt(t,0.07),0.15,if(lt(t,0.1),0.8,0.1)))':eval=frame,afade=t=out:st=0.1:d=0.06,volume=0.6",
  },
  boom: {
    src: "aevalsrc='sin(2*PI*(70*t-25*t*t))*exp(-t*3.2)':d=1.3:s=48000",
    af: 'lowpass=f=400,afade=t=in:d=0.005,volume=0.85',
  },
  riser: {
    src: "aevalsrc='0.5*sin(2*PI*(180*t+260*t*t))+0.2*sin(2*PI*(360*t+520*t*t))':d=1.6:s=48000",
    af: 'afade=t=in:d=1.4:curve=exp,afade=t=out:st=1.5:d=0.1,volume=1.6',
  },
  sparkle: {
    src: "aevalsrc='0.4*sin(2*PI*2093*t)*exp(-t*9)+0.35*sin(2*PI*2637*(t-0.08))*exp(-(t-0.08)*9)*gt(t,0.08)+0.3*sin(2*PI*3136*(t-0.16))*exp(-(t-0.16)*9)*gt(t,0.16)':d=0.9:s=48000",
    af: 'aecho=0.6:0.5:60:0.3,volume=5',
  },
};

for (const b of BUILTIN_SFX) if (!RECIPES[b.id]) throw new Error(`no recipe for built-in sound ${b.id}`);

/** Path of a built-in effect's WAV, making it on first use. */
export async function builtinSfx(id: string): Promise<string> {
  const r = RECIPES[id];
  if (!r) throw new Error(`없는 기본 효과음: ${id}`);
  const out = path.join(sfxDir, `${id}.v${VERSION}.wav`);
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(sfxDir, { recursive: true });
  const part = out + '.part.wav';
  await runOk(ff(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', r.src, '-af', `${r.af},alimiter=limit=0.9:attack=1:release=20`, '-ar', '48000', '-ac', '1', part]);
  fs.renameSync(part, out);
  return out;
}
