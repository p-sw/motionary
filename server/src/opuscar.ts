// The lemo-opuscar library: film-direction guides, render tools and style prompts
// the agents follow to build a video in code (github.com/lemomo-ai/lemo-opuscar).

import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from './config.ts';
import type { JobContext } from './jobs.ts';
import { runOk } from './proc.ts';

export const OPUSCAR_REPO = 'https://github.com/lemomo-ai/lemo-opuscar.git';

export function libPath() {
  return path.resolve(getSettings().opuscarPath);
}

export function opuscarStatus() {
  const lib = libPath();
  const has = (p: string) => fs.existsSync(path.join(lib, p));
  return {
    path: lib,
    installed: has('DIRECTOR.md') && has('TECHNIQUE.md') && has('core'),
    deps: has('node_modules/playwright-core') && (has('.venv/bin/python') || has('.venv/Scripts/python.exe')),
  };
}

export interface OpuscarStyle {
  slug: string;
  en: string;
  cn?: string;
  category: string;
  line?: string;
  uses?: string[];
}

let styleCache: { lib: string; styles: OpuscarStyle[] } | null = null;

export function listStyles(): OpuscarStyle[] {
  const lib = libPath();
  if (styleCache?.lib === lib) return styleCache.styles;
  const dir = path.join(lib, 'styles');
  const styles: OpuscarStyle[] = [];
  try {
    for (const slug of fs.readdirSync(dir)) {
      if (slug.startsWith('_')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, slug, 'style.json'), 'utf8'));
        styles.push({ slug, en: j.en ?? slug, cn: j.cn, category: j.category_en ?? '', line: j.line, uses: j.uses });
      } catch {}
    }
  } catch {}
  styles.sort((a, b) => a.category.localeCompare(b.category) || a.en.localeCompare(b.en));
  if (styles.length) styleCache = { lib, styles };
  return styles;
}

export function styleExists(slug?: string | null) {
  return !!slug && fs.existsSync(path.join(libPath(), 'styles', slug, 'STYLE.md'));
}

/** Clones or updates the library, then installs its core tools (npm, headless browser, Python venv). */
export async function setupOpuscar(ctx: JobContext, tiers: string[] = []) {
  const lib = libPath();
  const onLine = (l: string) => ctx.log('stderr', l.slice(0, 500));
  const env = { ...process.env, LEMO_OPUSCAR_HOME: lib };
  if (!fs.existsSync(path.join(lib, '.git'))) {
    if (fs.existsSync(lib) && fs.readdirSync(lib).length) throw new Error(`${lib} 폴더가 비어 있지 않고 git 저장소도 아닙니다`);
    ctx.stage('lemo-opuscar 내려받는 중');
    // The same sparse clone the library's own setup makes (guides, tools, style prompts; no demo media).
    await runOk('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', 'main', OPUSCAR_REPO, lib], { signal: ctx.signal, onLine });
    await runOk('git', ['-C', lib, 'sparse-checkout', 'set', '--no-cone', '/*', '!/styles/*/demo/', '!/styleboard/', '!/docs/readme/', '!/styles/*/poster.jpg'], {
      signal: ctx.signal,
      onLine,
    }).catch(() => runOk('git', ['-C', lib, 'sparse-checkout', 'disable'], { signal: ctx.signal }));
    await runOk('git', ['-C', lib, 'config', 'lemo.managed', 'true'], { signal: ctx.signal });
  }
  const setup = path.join(lib, 'plugin/skills/lemo-opuscar/scripts/setup.sh');
  ctx.stage('lemo-opuscar 확인 및 업데이트 중');
  await runOk('sh', [setup], { cwd: lib, env, signal: ctx.signal, onLine });
  styleCache = null;
  ctx.stage('필요한 도구 설치 중 (처음에는 몇 분 걸립니다)');
  await runOk('sh', [setup, 'deps', ...tiers], { cwd: lib, env, signal: ctx.signal, onLine });
  ctx.log('info', `설치 완료: ${lib}`);
}
