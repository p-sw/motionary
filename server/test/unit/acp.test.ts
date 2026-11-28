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
