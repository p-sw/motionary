// Claude Code specifics: claude-agent-acp runs its own bundled copy of the Claude CLI.
// That copy must reach the subscription login of the CLI the user signed in with,
// so Motionary keeps API-key variables away from it and, when the bundled copy
// still reports "not logged in", points it at the user's installed `claude`
// (CLAUDE_CODE_EXECUTABLE), which is the binary that holds the login.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../proc.ts';
import type { AgentProvider } from '../../../shared/types.ts';

/**
 * Inherited variables that stop the bundled CLI from using the subscription login:
 * an API key or bearer token outranks the claude.ai login (and an old or empty one
 * fails with "Invalid API key · Please run /login"), and the CLAUDECODE family,
 * set when Motionary is started from inside a Claude Code session, makes the child
 * think it is nested in that session. A value set explicitly in the agent's
 * settings (`env`) is still applied.
 */
export const CLAUDE_UNSET_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
];

export function isClaudeAgent(a: Pick<AgentProvider, 'id' | 'command' | 'args'>): boolean {
  return a.id === 'claude' || [a.command, ...a.args].some((x) => /claude-agent-acp/.test(x));
}

/** The environment changes to launch an agent with. */
export function launchEnv(a: AgentProvider, claudeExecutable?: string): { env?: Record<string, string>; unsetEnv?: string[] } {
  if (!isClaudeAgent(a)) return { env: a.env };
  const env: Record<string, string> = { ...(a.env ?? {}) };
  if (claudeExecutable && !env.CLAUDE_CODE_EXECUTABLE) env.CLAUDE_CODE_EXECUTABLE = claudeExecutable;
  return { env, unsetEnv: CLAUDE_UNSET_ENV.filter((k) => !(k in env)) };
}

/** Where the Claude CLI installers put `claude`, after the PATH entries. */
function candidateDirs(): string[] {
  const home = os.homedir();
  const fromPath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return [
    ...fromPath,
    path.join(home, '.claude', 'local'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
}

/** The user's installed `claude` CLI, or undefined. Skips the copy inside claude-agent-acp's own packages. */
export function findInstalledClaude(): string | undefined {
  const forced = process.env.MOTIONARY_CLAUDE_BIN;
  if (forced) return fs.existsSync(forced) ? forced : undefined;
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const dir of candidateDirs()) {
    if (/node_modules|_npx/.test(dir)) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        const st = fs.statSync(p);
        if (st.isFile()) return fs.realpathSync(p);
      } catch {}
    }
  }
  return undefined;
}

export interface ClaudeCliStatus {
  loggedIn: boolean;
  authMethod?: string;
  apiProvider?: string;
  apiKeySource?: string;
  subscriptionType?: string;
  email?: string;
}

/** `claude auth status --json` of a CLI binary, run with the same environment the agent gets. */
export async function claudeAuthStatus(bin: string, a: AgentProvider): Promise<ClaudeCliStatus | undefined> {
  const { env: extra, unsetEnv } = launchEnv(a);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of unsetEnv ?? []) delete env[k];
  Object.assign(env, extra ?? {});
  delete env.CLAUDE_CODE_EXECUTABLE;
  try {
    const r = await run(bin, ['auth', 'status', '--json'], { env, timeoutMs: 15000 });
    const parsed = JSON.parse(r.stdout.trim());
    return parsed && typeof parsed.loggedIn === 'boolean' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function describeStatus(s: ClaudeCliStatus | undefined): string {
  if (!s) return '확인 불가';
  if (!s.loggedIn && !s.apiKeySource) return '로그인 안 됨';
  const parts = [s.subscriptionType ? `구독 ${s.subscriptionType}` : s.authMethod, s.apiKeySource && `API 키(${s.apiKeySource})`, s.email];
  return parts.filter(Boolean).join(' · ') || '로그인됨';
}

/** One line for the `_auth/status_update` claude-agent-acp sends. */
export function describeAgentAuth(st: any): string {
  if (!st || typeof st !== 'object') return '';
  const label = st.label ?? st.kind ?? '';
  const detail = st.detail ? ` (${st.detail})` : '';
  const who = st.account?.email ? ` · ${st.account.email}` : '';
  return `${label}${detail}${who}`;
}

/** Variables from CLAUDE_UNSET_ENV that are set in Motionary's own environment (names only). */
export function presentBlockedVars(): string[] {
  return CLAUDE_UNSET_ENV.filter((k) => process.env[k] !== undefined);
}
