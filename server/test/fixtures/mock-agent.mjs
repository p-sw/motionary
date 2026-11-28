#!/usr/bin/env node
// A stand-in ACP agent for tests and offline demos. It speaks ACP v1 over stdio
// and does the smallest version of each Motionary task with ffmpeg, so the whole
// app can run end to end without a signed-in CLI.
//   MOTIONARY_MOCK_AGENT=server/test/fixtures/mock-agent.mjs npm run dev
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const sessions = new Map();
// Models, like the real adapters: a `model` config option (claude-agent-acp, codex-acp),
// or with MOCK_MODEL_API=legacy the older `models` field, or none at all.
const MODELS = [
  { value: 'mock-default', name: 'Mock Default' },
  { value: 'mock-fast', name: 'Mock Fast', description: 'Quicker' },
];
const modelApi = process.env.MOCK_MODEL_API || 'config';
const sessionModel = new Map();
const modelFields = (sid) => {
  const current = sessionModel.get(sid);
  if (modelApi === 'config')
    return { configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current, options: [{ group: 'all', name: 'All', options: MODELS }] }] };
  if (modelApi === 'legacy') return { models: { currentModelId: current, availableModels: MODELS.map((m) => ({ modelId: m.value, name: m.name })) } };
  return {};
};
let nextReq = 1000;
const waiting = new Map();
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const say = (sid, text) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextReq++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const ffmpeg = process.env.FFMPEG || 'ffmpeg';
function makeVideo(out, seconds, color) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=640x360:r=24:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-vf', `drawbox=x='mod(t*200,600)':y=150:w=40:h=40:color=white:t=fill`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out,
  ]);
}

async function work(sid, cwd, text) {
  say(sid, '작업을 시작합니다. ');
  update(sid, { sessionUpdate: 'plan', entries: [{ content: '파일 읽기', status: 'completed', priority: 'high' }, { content: '결과 만들기', status: 'in_progress', priority: 'high' }] });
  update(sid, { sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'Write output', kind: 'edit', status: 'pending' });
  const perm = await ask('session/request_permission', {
    sessionId: sid,
    toolCall: { toolCallId: 'tc1', title: 'Write output' },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  });
  if (perm?.outcome?.outcome !== 'selected' || perm.outcome.optionId === 'no') {
    say(sid, 'permission denied');
    return;
  }
  if (fs.existsSync(path.join(cwd, 'scenes.json'))) {
    const scenes = JSON.parse(fs.readFileSync(path.join(cwd, 'scenes.json'), 'utf8'));
    // A time-range prompt asks for {common, segments: [{index, description, technique}]}.
    const ranged = /"segments"/.test(text);
    const mockTech = (name, i) => ({
      name,
      category: i % 2 ? 'transition' : 'typography',
      summary: 'A test technique.',
      tags: ['mock'],
      opuscarStyle: null,
      skill: `# ${name}\n\n## When to use it\nTests.\n`,
    });
    const out = ranged
      ? {
          summary: 'Mock range analysis',
          common: mockTech('Mock common look', 0),
          segments: scenes.map((s) => ({ index: s.index, description: `slice ${s.index}`, technique: mockTech(`Mock slice ${s.index + 1}`, s.index) })),
        }
      : {
      summary: 'Mock analysis',
      scenes: scenes.map((s) => ({
        index: s.index,
        description: `scene ${s.index}`,
        techniques: [
          {
            name: `Mock technique ${s.index + 1}`,
            category: s.index % 2 ? 'transition' : 'typography',
            summary: 'A test technique.',
            tags: ['mock'],
            opuscarStyle: null,
            skill: `# Mock technique ${s.index + 1}\n\n## When to use it\nTests.\n`,
          },
        ],
      })),
    };
    // MOCK_AGENT_DELAY_MS slows each scene down, to watch the progress UI in a demo.
    const delay = Number(process.env.MOCK_AGENT_DELAY_MS || 0);
    for (const s of scenes) {
      const strip = `frames/scene_${String(s.index).padStart(2, '0')}.jpg`;
      update(sid, { sessionUpdate: 'tool_call', toolCallId: `read${s.index}`, title: `Read ${strip}`, kind: 'read', status: 'in_progress' });
      if (delay) await new Promise((r) => setTimeout(r, delay));
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: `read${s.index}`, status: 'completed' });
      fs.appendFileSync(path.join(cwd, 'progress.txt'), `${s.index}\n`);
      if (delay) await new Promise((r) => setTimeout(r, delay));
    }
    fs.writeFileSync(path.join(cwd, 'techniques.json'), JSON.stringify(out, null, 2));
    say(sid, `${scenes.length} techniques written.`);
  } else if (fs.existsSync(path.join(cwd, 'SEQUENCE.md'))) {
    const f = path.join(cwd, 'sequence.json');
    const seq = JSON.parse(fs.readFileSync(f, 'utf8'));
    seq.transitions = seq.transitions.map(() => ({ type: 'crossfade', duration: 0.4 }));
    fs.writeFileSync(f, JSON.stringify(seq, null, 2));
    say(sid, 'Transitions set to crossfade.');
  } else if (fs.existsSync(path.join(cwd, 'techniques', '01-effect.md'))) {
    // "적용결과 미리보기" sample render.
    makeVideo(path.join(cwd, 'out', 'clip.mp4'), 3, 'darkgreen');
    say(sid, 'Sample rendered.');
  } else if (fs.existsSync(path.join(cwd, 'MOTIONARY.md'))) {
    const revision = /Revision round (\d+)/.exec(text);
    const secs = revision ? 3 + Number(revision[1]) : 3;
    makeVideo(path.join(cwd, 'out', 'clip.mp4'), secs, revision ? 'navy' : 'darkred');
    fs.writeFileSync(path.join(cwd, 'index.html'), '<!doctype html><canvas></canvas><script>window.DUR=3;window.render=()=>{};window.READY=true</script>');
    fs.writeFileSync(
      path.join(cwd, 'timeline.json'),
      JSON.stringify({ duration: secs, segments: [{ start: 0, end: secs / 2, label: 'Hook', techniques: [] }, { start: secs / 2, end: secs, label: 'Ending', techniques: [] }] }),
    );
    say(sid, revision ? `Revision ${revision[1]} applied.` : 'Clip rendered.');
  } else {
    say(sid, `OK [model:${sessionModel.get(sid)}]`);
  }
  update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed' });
}

let buf = '';
process.stdin.on('data', async (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id != null && !msg.method) {
      waiting.get(msg.id)?.(msg.result);
      waiting.delete(msg.id);
      continue;
    }
    const { id, method, params } = msg;
    try {
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true } }, agentInfo: { name: 'mock-agent', version: '1.0' }, authMethods: [] } });
        // Like claude-agent-acp: report the sign-in, and whether an API key reached us.
        send({ method: '_auth/status_update', params: { authStatus: { kind: 'account', label: 'Mock login', detail: process.env.ANTHROPIC_API_KEY ? 'api-key-leaked' : 'subscription' } } });
      }
      // MOCK_NEEDS_EXECUTABLE: act like a bundled CLI that cannot see the login until
      // CLAUDE_CODE_EXECUTABLE points at the user's own CLI.
      else if (method === 'session/prompt' && process.env.MOCK_NEEDS_EXECUTABLE && !process.env.CLAUDE_CODE_EXECUTABLE)
        send({ id, error: { code: -32000, message: 'Authentication required' } });
      else if (method === 'session/new') {
        const sid = 'sess_' + Math.random().toString(36).slice(2);
        sessions.set(sid, params.cwd);
        sessionModel.set(sid, 'mock-default');
        send({ id, result: { sessionId: sid, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'bypassPermissions', name: 'Bypass' }] }, ...modelFields(sid) } });
      } else if (method === 'session/set_mode') send({ id, result: {} });
      else if ((method === 'session/set_config_option' && modelApi === 'config' && params.configId === 'model') || (method === 'session/set_model' && modelApi === 'legacy')) {
        const want = params.value ?? params.modelId;
        if (!MODELS.some((m) => m.value === want)) send({ id, error: { code: -32602, message: `Unknown model: ${want}` } });
        else {
          sessionModel.set(params.sessionId, want);
          send({ id, result: modelFields(params.sessionId) });
        }
      }
      else if (method === 'session/prompt') {
        const text = (params.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        await work(params.sessionId, sessions.get(params.sessionId), text);
        send({ id, result: { stopReason: 'end_turn' } });
      } else if (method === 'session/cancel') {
        /* notification */
      } else if (id != null) send({ id, error: { code: -32601, message: 'Method not found' } });
    } catch (e) {
      if (id != null) send({ id, error: { code: -32603, message: String(e?.message || e) } });
    }
  }
});
