import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getModelLists, runAgentTask, testAgent } from '../../src/acp/agents.ts';
import { getSettings, saveSettings } from '../../src/config.ts';
import type { JobContext } from '../../src/jobs.ts';

const mock = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/mock-agent.mjs');

function fakeCtx(logs: string[]): JobContext {
  return { job: {} as any, signal: new AbortController().signal, log: (_k, t) => void logs.push(t), stage() {}, progress() {}, check() {} };
}

test('the model chosen in settings reaches the agent, and its model list is remembered', async () => {
  process.env.MOTIONARY_MOCK_AGENT = mock;
  const before = getSettings().agents;
  try {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
    const logs: string[] = [];
    await testAgent(fakeCtx(logs), 'codex', false);
    assert.ok(logs.some((l) => l.includes('Mock Fast (mock-fast)')), logs.join('\n'));
    const list = getModelLists().codex;
    assert.deepEqual(list?.models.map((m) => m.id), ['mock-default', 'mock-fast']);
    assert.equal(list?.current, 'mock-default');

    saveSettings({ agents: before.map((a) => (a.id === 'codex' ? { ...a, model: 'mock-fast' } : a)) });
    const r = await runAgentTask(fakeCtx(logs), { agentId: 'codex', cwd, prompt: 'hello' });
    assert.match(r.text, /model:mock-fast/);
    assert.ok(logs.includes('모델: mock-fast'), logs.join('\n'));
    // The CLI default stays what a fresh session started with.
    assert.equal(getModelLists().codex?.current, 'mock-default');

    saveSettings({ agents: before.map((a) => (a.id === 'codex' ? { ...a, model: 'gone-model' } : a)) });
    const r2 = await runAgentTask(fakeCtx(logs), { agentId: 'codex', cwd, prompt: 'hello' });
    assert.match(r2.text, /model:mock-default/);
    assert.ok(logs.some((l) => l.includes("'gone-model'로 바꾸지 못해")), logs.join('\n'));
  } finally {
    delete process.env.MOTIONARY_MOCK_AGENT;
    saveSettings({ agents: before });
  }
});
