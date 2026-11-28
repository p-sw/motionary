import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpClient } from '../../src/acp/client.ts';
import { CLAUDE_UNSET_ENV, claudeAuthStatus, isClaudeAgent, launchEnv } from '../../src/acp/claude.ts';
import { resetClaudeExecutable, runAgentTask } from '../../src/acp/agents.ts';
import { DEFAULT_AGENTS } from '../../src/config.ts';
import type { JobContext } from '../../src/jobs.ts';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const mock = path.join(fixtures, 'mock-agent.mjs');
const fakeClaude = path.join(fixtures, 'fake-claude.mjs');
const claude = DEFAULT_AGENTS.find((a) => a.id === 'claude')!;
const codex = DEFAULT_AGENTS.find((a) => a.id === 'codex')!;

function fakeCtx(logs: string[]): JobContext {
  return {
    job: {} as any,
    signal: new AbortController().signal,
    log: (_k, t) => logs.push(t),
    stage() {},
    progress() {},
    check() {},
  };
}

test('claude agent drops API-key variables but keeps explicit settings', () => {
  assert.ok(isClaudeAgent(claude));
  assert.ok(!isClaudeAgent(codex));
  const l = launchEnv(claude);
  assert.deepEqual(l.unsetEnv, CLAUDE_UNSET_ENV);
  const explicit = launchEnv({ ...claude, env: { ANTHROPIC_API_KEY: 'sk-mine' } }, '/bin/claude');
  assert.ok(!explicit.unsetEnv!.includes('ANTHROPIC_API_KEY'));
  assert.equal(explicit.env!.CLAUDE_CODE_EXECUTABLE, '/bin/claude');
  assert.equal(launchEnv(codex).unsetEnv, undefined);
});

test('unsetEnv keeps an inherited API key away from the agent', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-stale';
  try {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
    const seen = async (unsetEnv?: string[]) => {
      const c = new AcpClient({ command: process.execPath, args: [mock], cwd, unsetEnv });
      const got = new Promise<any>((r) => c.once('auth', r));
      await c.start();
      const st = await got;
      c.close();
      return st.detail;
    };
    assert.equal(await seen(), 'api-key-leaked');
    assert.equal(await seen(['ANTHROPIC_API_KEY']), 'subscription');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('reads `claude auth status --json`', async () => {
  const st = await claudeAuthStatus(fakeClaude, claude);
  assert.equal(st?.loggedIn, true);
  assert.equal(st?.subscriptionType, 'max');
});

test('falls back to the installed claude CLI when the bundled one is not signed in', async () => {
  process.env.MOTIONARY_MOCK_AGENT = mock;
  process.env.MOCK_NEEDS_EXECUTABLE = '1';
  process.env.MOTIONARY_CLAUDE_BIN = fakeClaude;
  resetClaudeExecutable();
  try {
    const logs: string[] = [];
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
    const r = await runAgentTask(fakeCtx(logs), { agentId: 'claude', cwd, prompt: 'hello' });
    assert.equal(r.stopReason, 'end_turn');
    assert.ok(logs.some((l) => l.includes('설치된 Claude CLI로 다시 연결')), logs.join('\n'));

    // Without a signed-in installed CLI the error explains what to check.
    resetClaudeExecutable();
    process.env.MOTIONARY_CLAUDE_BIN = path.join(cwd, 'missing-claude');
    await assert.rejects(runAgentTask(fakeCtx([]), { agentId: 'claude', cwd, prompt: 'hello' }), /claude auth status/);
  } finally {
    delete process.env.MOTIONARY_MOCK_AGENT;
    delete process.env.MOCK_NEEDS_EXECUTABLE;
    delete process.env.MOTIONARY_CLAUDE_BIN;
    resetClaudeExecutable();
  }
});
