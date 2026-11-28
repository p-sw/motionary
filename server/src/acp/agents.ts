import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dirs, getSettings, runtimeAgent } from '../config.ts';
import { emit } from '../events.ts';
import type { JobContext } from '../jobs.ts';
import { AcpClient, AuthRequiredError, contentText, type ContentBlock, type ModelOutcome, type SessionModels, type SessionUpdate } from './client.ts';
import { claudeAuthStatus, describeAgentAuth, describeStatus, findInstalledClaude, isClaudeAgent, launchEnv, presentBlockedVars } from './claude.ts';
import type { AgentModelList, AgentProvider } from '../../../shared/types.ts';

// ---- models each agent offers (remembered from the last session it opened) ----

const modelsFile = path.join(dirs.db, 'agent-models.json');

export function getModelLists(): Record<string, AgentModelList> {
  try {
    return JSON.parse(fs.readFileSync(modelsFile, 'utf8'));
  } catch {
    return {};
  }
}

function rememberModels(agentId: string, sm: SessionModels | null) {
  if (!sm || !sm.models.length) return;
  const all = getModelLists();
  const prev = all[agentId];
  const next: AgentModelList = { models: sm.models, current: sm.current ?? prev?.current, fetchedAt: new Date().toISOString() };
  if (prev && JSON.stringify({ ...prev, fetchedAt: '' }) === JSON.stringify({ ...next, fetchedAt: '' })) return;
  all[agentId] = next;
  try {
    fs.writeFileSync(modelsFile + '.tmp', JSON.stringify(all, null, 2));
    fs.renameSync(modelsFile + '.tmp', modelsFile);
    emit({ type: 'changed', collection: 'settings' });
  } catch {}
}

function logModel(ctx: JobContext, agent: AgentProvider, o: ModelOutcome, sm: SessionModels | null) {
  switch (o.status) {
    case 'default':
      ctx.log('info', `모델: CLI 기본값${sm?.current ? ` (${sm.current})` : ''}`);
      break;
    case 'set':
    case 'already':
      ctx.log('info', `모델: ${o.model}`);
      break;
    case 'unsupported':
      ctx.log('error', `${agent.label}은(는) ACP로 모델을 바꿀 수 없어서 '${o.model}' 대신 CLI 기본 모델로 진행합니다`);
      break;
    case 'failed': {
      const known = sm?.models.length ? ` (고를 수 있는 모델: ${sm.models.map((m) => m.id).join(', ')})` : '';
      ctx.log('error', `모델 '${o.model}'로 바꾸지 못해 CLI 기본 모델로 진행합니다: ${o.error}${known}`);
      break;
    }
  }
}

export function getAgent(id?: string): AgentProvider {
  const s = getSettings();
  const want = id || s.defaultAgent;
  const a = s.agents.find((x) => x.id === want) ?? s.agents.find((x) => x.id === s.defaultAgent) ?? s.agents[0];
  if (!a) throw new Error('설정된 에이전트가 없습니다');
  if (!a.enabled) throw new Error(`${a.label} 에이전트가 꺼져 있습니다 (설정에서 켜 주세요)`);
  return runtimeAgent(a);
}

interface Live {
  client: AcpClient;
  agentId: string;
  model?: string;
  sessionId: string;
  cwd: string;
  timer: NodeJS.Timeout | null;
}

/** Agent sessions kept alive between a clip's first render and its revisions. */
const pool = new Map<string, Live>();
const IDLE_MS = 30 * 60 * 1000;

function park(key: string, live: Live) {
  if (live.timer) clearTimeout(live.timer);
  live.timer = setTimeout(() => {
    live.client.close();
    pool.delete(key);
  }, IDLE_MS);
  live.timer.unref();
  pool.set(key, live);
}

export function dropSession(key: string) {
  const l = pool.get(key);
  if (l) {
    l.client.close();
    if (l.timer) clearTimeout(l.timer);
    pool.delete(key);
  }
}

export function closeAllSessions() {
  for (const k of [...pool.keys()]) dropSession(k);
}

export interface AgentTaskOptions {
  agentId?: string;
  cwd: string;
  prompt: string;
  images?: string[];
  /** Reuse the live session under this key (and keep it alive afterwards). */
  sessionKey?: string;
  /** A previous session id to resume with session/load when no live session exists. */
  resumeSessionId?: string;
}

export interface AgentTaskResult {
  sessionId: string;
  text: string;
  stopReason: string;
  resumed: boolean;
}

function attachLogging(client: AcpClient, ctx: JobContext) {
  let msgBuf = '';
  let thoughtBuf = '';
  let flushTimer: NodeJS.Timeout | null = null;
  const titles = new Map<string, string>();
  let fullText = '';
  const flush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    if (thoughtBuf) ctx.log('thought', thoughtBuf);
    if (msgBuf) ctx.log('message', msgBuf);
    msgBuf = thoughtBuf = '';
  };
  const later = () => {
    if (!flushTimer) flushTimer = setTimeout(flush, 500);
  };
  const onUpdate = (_sid: string, u: SessionUpdate) => {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const t = contentText(u.content);
        msgBuf += t;
        fullText += t;
        later();
        break;
      }
      case 'agent_thought_chunk':
        thoughtBuf += contentText(u.content);
        later();
        break;
      case 'tool_call': {
        flush();
        const title = u.title || u.kind || 'tool';
        titles.set(u.toolCallId, title);
        ctx.log('tool', `${title}${u.status && u.status !== 'pending' ? ` · ${u.status}` : ''}`, u.toolCallId);
        break;
      }
      case 'tool_call_update': {
        const title = u.title || titles.get(u.toolCallId) || 'tool';
        titles.set(u.toolCallId, title);
        if (u.status || u.title) {
          const extra = u.status === 'failed' ? ` — ${contentText(u.content).slice(0, 300)}` : '';
          ctx.log('tool', `${title}${u.status ? ` · ${u.status}` : ''}${extra}`, u.toolCallId);
        }
        break;
      }
      case 'plan': {
        flush();
        const entries: any[] = u.entries ?? [];
        const mark = (s: string) => (s === 'completed' ? '✓' : s === 'in_progress' ? '✱' : '○');
        ctx.log('plan', entries.map((e) => `${mark(e.status)} ${e.content}`).join('\n'), 'plan');
        break;
      }
    }
  };
  const onStderr = (l: string) => ctx.log('stderr', l.slice(0, 2000));
  const onPerm = (title: string, opt: string) => ctx.log('info', `권한 자동 승인: ${title || '도구 사용'} (${opt})`);
  const onAuth = (st: any) => {
    const d = describeAgentAuth(st);
    if (d) ctx.log('info', `에이전트 인증 상태: ${d}`, 'agent-auth');
  };
  client.on('update', onUpdate);
  client.on('stderr', onStderr);
  client.on('permission', onPerm);
  client.on('auth', onAuth);
  return {
    text: () => fullText,
    reset: () => (fullText = ''),
    detach() {
      flush();
      client.off('update', onUpdate);
      client.off('stderr', onStderr);
      client.off('permission', onPerm);
      client.off('auth', onAuth);
    },
  };
}

function imageBlocks(files: string[]): ContentBlock[] {
  const out: ContentBlock[] = [];
  for (const f of files) {
    try {
      const ext = path.extname(f).toLowerCase();
      const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      out.push({ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType, uri: 'file://' + f });
    } catch {}
  }
  return out;
}

/** Claude Code: the installed `claude` CLI, once it has fixed a sign-in for this server run. */
let claudeExecutable: string | undefined;

/** For tests. */
export function resetClaudeExecutable() {
  claudeExecutable = undefined;
}

function newClient(agent: AgentProvider, cwd: string) {
  return new AcpClient({ command: agent.command, args: agent.args, cwd, ...launchEnv(agent, claudeExecutable) });
}

/**
 * claude-agent-acp runs its own bundled Claude CLI. When that copy reports "not logged in"
 * but the user's installed `claude` is signed in, switch the adapter to the installed one.
 * Returns true when a retry is worth it.
 */
async function claudeFallback(ctx: JobContext, agent: AgentProvider): Promise<boolean> {
  if (!isClaudeAgent(agent) || claudeExecutable || agent.env?.CLAUDE_CODE_EXECUTABLE || process.env.CLAUDE_CODE_EXECUTABLE) return false;
  const bin = findInstalledClaude();
  if (!bin) {
    ctx.log('info', '설치된 claude CLI를 PATH에서 찾지 못했습니다');
    return false;
  }
  const st = await claudeAuthStatus(bin, agent);
  ctx.log('info', `설치된 Claude CLI(${bin}) 로그인 상태: ${describeStatus(st)}`);
  if (!st?.loggedIn) return false;
  claudeExecutable = bin;
  ctx.log('info', '에이전트 내장 CLI 대신 설치된 Claude CLI로 다시 연결합니다');
  return true;
}

function authError(agent: AgentProvider, e: AuthRequiredError): Error {
  const lines = [`${agent.label} 인증에 실패했습니다 (${e.message}).`];
  if (isClaudeAgent(agent)) {
    const blocked = presentBlockedVars();
    if (blocked.length) lines.push(`Motionary를 실행한 환경의 ${blocked.join(', ')} 변수는 구독 로그인을 쓰도록 에이전트에 넘기지 않았습니다.`);
    lines.push('터미널에서 `claude auth status`로 로그인 상태를 확인하고, 로그인되어 있지 않으면 `claude` 실행 후 /login 으로 Claude 구독 계정에 로그인해 주세요.');
  } else lines.push('터미널에서 CLI에 먼저 로그인해 주세요.');
  return new Error(lines.join('\n'));
}

/** Runs one prompt turn on a local CLI agent over ACP, streaming its work into the job log. */
export async function runAgentTask(ctx: JobContext, o: AgentTaskOptions): Promise<AgentTaskResult> {
  const agent = getAgent(o.agentId);
  try {
    return await runOnce(ctx, o, agent);
  } catch (e) {
    if (!(e instanceof AuthRequiredError)) throw e;
    ctx.log('error', `인증 오류: ${e.message}`);
    if (!ctx.signal.aborted && (await claudeFallback(ctx, agent))) {
      try {
        return await runOnce(ctx, o, agent);
      } catch (e2) {
        if (e2 instanceof AuthRequiredError) throw authError(agent, e2);
        throw e2;
      }
    }
    throw authError(agent, e);
  }
}

async function runOnce(ctx: JobContext, o: AgentTaskOptions, agent: AgentProvider): Promise<AgentTaskResult> {
  let live = o.sessionKey ? pool.get(o.sessionKey) : undefined;
  if (live && (!live.client.alive || live.agentId !== agent.id || (live.model ?? '') !== (agent.model ?? '') || live.cwd !== o.cwd)) {
    dropSession(o.sessionKey!);
    live = undefined;
  }
  let resumed = !!live;
  let client: AcpClient;
  let sessionId: string;
  if (live) {
    if (live.timer) clearTimeout(live.timer);
    client = live.client;
    sessionId = live.sessionId;
    ctx.log('info', `${agent.label} 세션을 이어서 사용합니다`);
  } else {
    ctx.log('cmd', `${agent.command} ${agent.args.join(' ')}`);
    client = newClient(agent, o.cwd);
    const early = attachLogging(client, ctx);
    try {
      const init = await client.start();
      const name = init.agentInfo?.title || init.agentInfo?.name || agent.label;
      ctx.log('info', `${name}${init.agentInfo?.version ? ' ' + init.agentInfo.version : ''} 연결됨 (ACP v${init.protocolVersion})`);
      if (o.resumeSessionId && (await client.loadSession(o.resumeSessionId, o.cwd, agent.preferredModes, agent.model))) {
        sessionId = o.resumeSessionId;
        resumed = true;
        ctx.log('info', '이전 세션을 불러왔습니다');
      } else {
        sessionId = (await client.newSession(o.cwd, agent.preferredModes, agent.model)).sessionId;
      }
      rememberModels(agent.id, client.sessionModels);
      logModel(ctx, agent, client.modelOutcome, client.sessionModels);
    } catch (e) {
      early.detach();
      client.kill();
      throw e;
    }
    early.detach();
  }

  const logging = attachLogging(client, ctx);
  const onAbort = () => {
    client.cancel(sessionId);
    setTimeout(() => client.kill(), 5000).unref();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  const blocks: ContentBlock[] = [{ type: 'text', text: o.prompt }];
  if (o.images?.length && client.supportsImages()) blocks.push(...imageBlocks(o.images));
  let stopReason = 'end_turn';
  try {
    const r = await client.prompt(sessionId, blocks);
    stopReason = r?.stopReason ?? 'end_turn';
  } catch (e) {
    logging.detach();
    ctx.signal.removeEventListener('abort', onAbort);
    if (o.sessionKey) dropSession(o.sessionKey);
    else client.kill();
    throw e;
  }
  logging.detach();
  ctx.signal.removeEventListener('abort', onAbort);
  ctx.check();
  ctx.log('info', `에이전트 응답 종료 (${stopReason})`);
  if (o.sessionKey) park(o.sessionKey, { client, agentId: agent.id, model: agent.model, sessionId, cwd: o.cwd, timer: null });
  else client.close();
  if (stopReason === 'refusal') throw new Error('에이전트가 요청을 거절했습니다');
  return { sessionId, text: logging.text(), stopReason, resumed };
}

/** Connects to an agent and opens a session, to check it is installed and signed in. */
export async function testAgent(ctx: JobContext, agentId: string, withPrompt: boolean) {
  const found = getSettings().agents.find((a) => a.id === agentId);
  if (!found) throw new Error(`알 수 없는 에이전트: ${agentId}`);
  const agent = runtimeAgent(found);
  try {
    await testOnce(ctx, agent, withPrompt);
  } catch (e) {
    if (!(e instanceof AuthRequiredError)) throw e;
    ctx.log('error', `인증 오류: ${e.message}`);
    if (await claudeFallback(ctx, agent)) {
      try {
        return await testOnce(ctx, agent, withPrompt);
      } catch (e2) {
        if (e2 instanceof AuthRequiredError) throw authError(agent, e2);
        throw e2;
      }
    }
    throw authError(agent, e);
  }
}

async function testOnce(ctx: JobContext, agent: AgentProvider, withPrompt: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motionary-test-'));
  const client = newClient(agent, dir);
  const logging = attachLogging(client, ctx);
  ctx.log('cmd', `${agent.command} ${agent.args.join(' ')}`);
  try {
    const init = await client.start();
    ctx.log('info', `연결됨: ${init.agentInfo?.title || init.agentInfo?.name || agent.label} ${init.agentInfo?.version ?? ''}`);
    ctx.log('info', `이미지 입력: ${client.supportsImages() ? '지원' : '미지원'} · 세션 불러오기: ${init.agentCapabilities?.loadSession ? '지원' : '미지원'}`);
    if (init.authMethods?.length) ctx.log('info', `로그인 방식: ${init.authMethods.map((m) => m.id).join(', ')}`);
    const s = await client.newSession(dir, agent.preferredModes, agent.model);
    ctx.log('info', `세션 생성 성공${s.modes ? ` · 모드: ${s.modes.availableModes.map((m) => m.id).join(', ')}` : ''}`);
    const sm = client.sessionModels;
    rememberModels(agent.id, sm);
    if (sm?.models.length) ctx.log('info', `고를 수 있는 모델: ${sm.models.map((m) => (m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id)).join(', ')}`);
    else ctx.log('info', '이 에이전트는 ACP로 모델 목록을 알려주지 않아요');
    logModel(ctx, agent, client.modelOutcome, sm);
    if (withPrompt) {
      const r = await client.prompt(s.sessionId, [{ type: 'text', text: 'Reply with exactly: OK' }]);
      ctx.log('info', `응답 완료 (${r.stopReason}): ${logging.text().trim().slice(0, 200)}`);
    }
  } finally {
    logging.detach();
    client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
