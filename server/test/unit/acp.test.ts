import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpClient, pickLoginMethod } from '../../src/acp/client.ts';

const mock = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/mock-agent.mjs');

test('talks ACP to an agent: initialize, session, permission, prompt', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
  const c = new AcpClient({ command: process.execPath, args: [mock], cwd });
  const init = await c.start();
  assert.equal(init.protocolVersion, 1);
  assert.ok(c.supportsImages());
  const s = await c.newSession(cwd, ['bypassPermissions']);
  const updates: string[] = [];
  let text = '';
  const perms: string[] = [];
  c.on('update', (_sid, u) => {
    updates.push(u.sessionUpdate);
    if (u.sessionUpdate === 'agent_message_chunk') text += u.content.text;
  });
  c.on('permission', (_t, opt) => perms.push(opt));
  const r = await c.prompt(s.sessionId, [{ type: 'text', text: 'hello' }]);
  assert.equal(r.stopReason, 'end_turn');
  assert.ok(text.includes('OK'));
  assert.deepEqual(perms, ['Always allow']);
  assert.ok(updates.includes('tool_call') && updates.includes('plan'));
  c.close();
});

test('missing agent binary gives a clear error', async () => {
  const c = new AcpClient({ command: 'definitely-not-an-agent-xyz', args: [], cwd: os.tmpdir() });
  await assert.rejects(c.start(), /찾을 수 없습니다/);
});

test('login method never picks an API key', () => {
  assert.equal(pickLoginMethod([{ id: 'openai-api-key' }, { id: 'chatgpt' }])?.id, 'chatgpt');
  assert.equal(pickLoginMethod([{ id: 'gemini-api-key' }, { id: 'oauth-personal' }])?.id, 'oauth-personal');
  assert.equal(pickLoginMethod([{ id: 'gemini-api-key' }]), undefined);
});

async function promptModel(model: string | undefined, api?: string) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
  const c = new AcpClient({ command: process.execPath, args: [mock], cwd, env: api ? { MOCK_MODEL_API: api } : {} });
  await c.start();
  const s = await c.newSession(cwd, [], model);
  let text = '';
  c.on('update', (_sid, u) => {
    if (u.sessionUpdate === 'agent_message_chunk') text += u.content.text;
  });
  await c.prompt(s.sessionId, [{ type: 'text', text: 'hello' }]);
  c.close();
  return { text, outcome: c.modelOutcome, models: c.sessionModels };
}

test('model: empty keeps the CLI default and still lists the models', async () => {
  const r = await promptModel(undefined);
  assert.deepEqual(r.outcome, { status: 'default' });
  assert.match(r.text, /model:mock-default/);
  assert.equal(r.models?.via, 'config');
  assert.equal(r.models?.current, 'mock-default');
  assert.deepEqual(r.models?.models.map((m) => m.id), ['mock-default', 'mock-fast']);
});

test('model: set through the session config option', async () => {
  const r = await promptModel('mock-fast');
  assert.deepEqual(r.outcome, { status: 'set', model: 'mock-fast' });
  assert.match(r.text, /model:mock-fast/);
});

test('model: set through the older session/set_model', async () => {
  const r = await promptModel('mock-fast', 'legacy');
  assert.equal(r.models?.via, 'legacy');
  assert.deepEqual(r.outcome, { status: 'set', model: 'mock-fast' });
  assert.match(r.text, /model:mock-fast/);
});

test('model: an unknown model or an agent without models falls back to the default', async () => {
  const bad = await promptModel('nope');
  assert.equal(bad.outcome.status, 'failed');
  assert.match(bad.text, /model:mock-default/);
  const none = await promptModel('mock-fast', 'none');
  assert.deepEqual(none.outcome, { status: 'unsupported', model: 'mock-fast' });
  assert.equal(none.models, null);
});
