import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentProvider, Settings } from '../../shared/types.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../..');
export const DATA_DIR = path.resolve(process.env.MOTIONARY_DATA || path.join(REPO_ROOT, 'data'));
export const PORT = Number(process.env.PORT || 5317);
export const HOST = process.env.HOST || '127.0.0.1';

export const dirs = {
  db: path.join(DATA_DIR, 'db'),
  jobs: path.join(DATA_DIR, 'jobs'),
  sources: path.join(DATA_DIR, 'sources'),
  techniques: path.join(DATA_DIR, 'techniques'),
  clips: path.join(DATA_DIR, 'clips'),
  sequences: path.join(DATA_DIR, 'sequences'),
  uploads: path.join(DATA_DIR, 'uploads'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

export const DEFAULT_AGENTS: AgentProvider[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'npx',
    args: ['-y', '@agentclientprotocol/claude-agent-acp@latest'],
    preferredModes: ['bypassPermissions', 'acceptEdits'],
    enabled: true,
  },
  {
    id: 'codex',
    label: 'Codex',
    command: 'npx',
    args: ['-y', '@agentclientprotocol/codex-acp@latest'],
    preferredModes: ['full-access', 'agent-full-access', 'auto', 'agent'],
    enabled: true,
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    command: 'agy',
    args: ['acp', '--dangerously-skip-permissions'],
    preferredModes: [],
    enabled: true,
  },
];

export const DEFAULT_SETTINGS: Settings = {
  defaultAgent: 'claude',
  agents: DEFAULT_AGENTS,
  opuscarPath: process.env.MOTIONARY_OPUSCAR || path.join(os.homedir(), 'lemo-opuscar'),
  ytDlpPath: 'yt-dlp',
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
  language: '한국어',
  maxConcurrentJobs: 2,
  maxScenes: 30,
  sceneThreshold: 0.3,
};

const settingsFile = path.join(dirs.db, 'settings.json');
let cached: Settings | null = null;

export function getSettings(): Settings {
  if (cached) return cached;
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {}
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved };
  // Keep built-in agents present even if an older settings file lacks them.
  const ids = new Set(merged.agents.map((a) => a.id));
  for (const a of DEFAULT_AGENTS) if (!ids.has(a.id)) merged.agents.push(a);
  cached = merged;
  return merged;
}

/** The command actually launched for an agent. MOTIONARY_MOCK_AGENT (tests, offline demos) swaps in the mock agent. */
export function runtimeAgent(a: AgentProvider): AgentProvider {
  if (!process.env.MOTIONARY_MOCK_AGENT) return a;
  return { ...a, command: process.execPath, args: [process.env.MOTIONARY_MOCK_AGENT], preferredModes: [] };
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  fs.writeFileSync(settingsFile + '.tmp', JSON.stringify(next, null, 2));
  fs.renameSync(settingsFile + '.tmp', settingsFile);
  cached = null;
  return getSettings();
}
