// A minimal Agent Client Protocol (v1) client over stdio.
// It launches a local agent (claude-agent-acp, codex-acp, `agy acp`, ...), which
// signs in with the credentials the user's CLI already has, so their existing
// subscription is used. No API keys pass through Motionary.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { killTree, spawnOpts } from '../proc.ts';

export const ACP_PROTOCOL_VERSION = 1;

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string; uri?: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string };

export interface AuthMethod {
  id: string;
  name?: string;
  description?: string | null;
}

export interface InitializeResult {
  protocolVersion: number;
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
  };
  agentInfo?: { name?: string; title?: string; version?: string } | null;
  authMethods?: AuthMethod[];
}

export interface SessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface SelectValue {
  value: string;
  name?: string;
  description?: string | null;
}

/** A session config option (ACP `configOptions`). Only `select` options matter here. */
export interface ConfigOption {
  id: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: unknown;
  /** Flat values, or groups of values. */
  options?: (SelectValue | { group: string; name?: string; options: SelectValue[] })[];
}

export interface NewSessionResult {
  sessionId: string;
  modes?: { currentModeId: string; availableModes: SessionMode[] } | null;
  configOptions?: ConfigOption[] | null;
  /** Older, unstable model API (`session/set_model`). */
  models?: { currentModelId?: string; availableModels: { modelId: string; name?: string; description?: string | null }[] } | null;
}

export interface ModelChoice {
  id: string;
  name: string;
  description?: string;
}

/** The models a session offers, and how to switch between them. */
export interface SessionModels {
  models: ModelChoice[];
  current?: string;
  /** `config`: session/set_config_option on `configId`. `legacy`: session/set_model. */
  via: 'config' | 'legacy';
  configId?: string;
}

/** What happened to the requested model when a session started. */
export type ModelOutcome =
  | { status: 'default' }
  | { status: 'set'; model: string }
  | { status: 'already'; model: string }
  | { status: 'unsupported'; model: string }
  | { status: 'failed'; model: string; error: string };

export interface PromptResult {
  stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | string;
}

/** A session/update notification, as the agent sent it. */
export interface SessionUpdate {
  sessionUpdate: string;
  [k: string]: any;
}

export class AcpError extends Error {
  constructor(
    message: string,
    public code?: number,
    public data?: unknown,
  ) {
    super(message);
  }
}

export class AuthRequiredError extends AcpError {}

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Variables removed from the inherited environment (before `env` is applied). */
  unsetEnv?: string[];
  /** Permission policy; Motionary runs locally for one user, so the default approves. */
  approve?: (req: any) => 'allow' | 'reject';
}

type Pending = { resolve: (v: any) => void; reject: (e: any) => void; method: string };

/**
 * Events: 'update' (sessionId, SessionUpdate), 'stderr' (line), 'permission' (title, optionName),
 * 'auth' (status object the agent reports about its own sign-in), 'exit' (code).
 */
export class AcpClient extends EventEmitter {
  private child: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = '';
  private exited = false;
  init: InitializeResult | null = null;

  constructor(private opts: AcpClientOptions) {
    super();
  }

  get alive() {
    return !!this.child && !this.exited;
  }

  async start(): Promise<InitializeResult> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of this.opts.unsetEnv ?? []) delete env[k];
    Object.assign(env, this.opts.env ?? {});
    const child = spawn(this.opts.command, this.opts.args, spawnOpts({ cwd: this.opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }));
    this.child = child;
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (e: any) =>
        reject(e.code === 'ENOENT' ? new AcpError(`에이전트 실행 파일을 찾을 수 없습니다: ${this.opts.command}`) : e),
      );
    });
    child.stdout!.on('data', (d: Buffer) => this.onData(d));
    let errBuf = '';
    child.stderr!.on('data', (d: Buffer) => {
      errBuf += d.toString();
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) this.emit('stderr', l);
    });
    child.on('exit', (code) => {
      this.exited = true;
      const err = new AcpError(`에이전트 프로세스가 종료되었습니다 (코드 ${code})`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.emit('exit', code);
    });
    await spawned;
    this.init = await this.request<InitializeResult>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      // The agents use their own file and shell tools in the project folder.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'motionary', title: 'Motionary', version: '0.1.0' },
    });
    return this.init;
  }

  supportsImages() {
    return !!this.init?.agentCapabilities?.promptCapabilities?.image;
  }

  /** Result of the last model request, for logging. */
  modelOutcome: ModelOutcome = { status: 'default' };
  /** Models the last opened session offered. */
  sessionModels: SessionModels | null = null;

  async newSession(cwd: string, preferredModes: string[] = [], model?: string): Promise<NewSessionResult> {
    let res: NewSessionResult;
    try {
      res = await this.request<NewSessionResult>('session/new', { cwd, mcpServers: [] });
    } catch (e) {
      if (!(e instanceof AuthRequiredError)) throw e;
      // Logged in through the CLI but the adapter wants an explicit pick: choose the
      // subscription sign-in, never an API-key method.
      const m = pickLoginMethod(this.init?.authMethods ?? []);
      if (!m) throw e;
      try {
        await this.request('authenticate', { methodId: m.id });
      } catch (err: any) {
        throw new AuthRequiredError(`${m.name ?? m.id} 로그인이 필요합니다: ${err?.message ?? err}`);
      }
      res = await this.request<NewSessionResult>('session/new', { cwd, mcpServers: [] });
    }
    await this.applyMode(res, preferredModes);
    await this.applyModel(res, model);
    return res;
  }

  async loadSession(sessionId: string, cwd: string, preferredModes: string[] = [], model?: string): Promise<boolean> {
    if (!this.init?.agentCapabilities?.loadSession) return false;
    try {
      const res = await this.request<NewSessionResult | null>('session/load', { sessionId, cwd, mcpServers: [] });
      const r: NewSessionResult = { ...(res ?? {}), sessionId };
      await this.applyMode(r, preferredModes);
      await this.applyModel(r, model);
      return true;
    } catch {
      return false;
    }
  }

  private async applyMode(res: NewSessionResult, preferred: string[]) {
    const avail = res.modes?.availableModes ?? [];
    for (const want of preferred) {
      const m = avail.find((x) => x.id === want);
      if (m) {
        if (res.modes?.currentModeId === m.id) return;
        try {
          await this.request('session/set_mode', { sessionId: res.sessionId, modeId: m.id });
        } catch {}
        return;
      }
    }
  }

  /**
   * Switches the session to `model` (a model id the agent lists). Empty means the
   * CLI's own default, so nothing is sent. A failure never stops the task: the
   * session keeps the agent's default and `modelOutcome` says why.
   */
  private async applyModel(res: NewSessionResult, model?: string) {
    const sm = sessionModels(res);
    this.sessionModels = sm;
    const want = model?.trim();
    if (!want) {
      this.modelOutcome = { status: 'default' };
      return;
    }
    if (!sm) {
      this.modelOutcome = { status: 'unsupported', model: want };
      return;
    }
    if (sm.current === want) {
      this.modelOutcome = { status: 'already', model: want };
      return;
    }
    try {
      if (sm.via === 'config') await this.request('session/set_config_option', { sessionId: res.sessionId, configId: sm.configId, value: want });
      else await this.request('session/set_model', { sessionId: res.sessionId, modelId: want });
      this.modelOutcome = { status: 'set', model: want };
    } catch (e: any) {
      this.modelOutcome = { status: 'failed', model: want, error: String(e?.message ?? e) };
    }
  }

  prompt(sessionId: string, prompt: ContentBlock[]): Promise<PromptResult> {
    return this.request<PromptResult>('session/prompt', { sessionId, prompt });
  }

  cancel(sessionId: string) {
    this.notify('session/cancel', { sessionId });
  }

  close() {
    if (!this.child) return;
    try {
      this.child.stdin?.end();
    } catch {}
    const pid = this.child.pid;
    setTimeout(() => {
      if (!this.exited) killTree(pid);
    }, 1500).unref();
  }

  kill() {
    if (this.child && !this.exited) killTree(this.child.pid);
  }

  // ---- JSON-RPC plumbing ----

  request<T = any>(method: string, params: unknown): Promise<T> {
    if (!this.child || this.exited) return Promise.reject(new AcpError('에이전트가 실행 중이 아닙니다'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    if (this.child && !this.exited) this.write({ jsonrpc: '2.0', method, params });
  }

  private write(msg: unknown) {
    this.child!.stdin!.write(JSON.stringify(msg) + '\n');
  }

  private onData(d: Buffer) {
    this.buf += d.toString();
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit('stderr', line);
        continue;
      }
      void this.dispatch(msg);
    }
  }

  private async dispatch(msg: any) {
    if (msg.id != null && (('result' in msg) || ('error' in msg)) && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        const { code, message, data } = msg.error;
        const text = `${message ?? 'error'}${data ? `: ${typeof data === 'string' ? data : JSON.stringify(data)}` : ''}`;
        const isAuth = code === -32000 || /auth/i.test(String(message));
        p.reject(isAuth ? new AuthRequiredError(text, code, data) : new AcpError(`${p.method}: ${text}`, code, data));
      } else p.resolve(msg.result);
      return;
    }
    if (msg.method && msg.id != null) {
      try {
        const result = await this.handleRequest(msg.method, msg.params);
        this.write({ jsonrpc: '2.0', id: msg.id, result });
      } catch (e: any) {
        this.write({ jsonrpc: '2.0', id: msg.id, error: { code: e.code ?? -32603, message: String(e.message ?? e) } });
      }
      return;
    }
    if (msg.method) this.handleNotification(msg.method, msg.params);
  }

  private async handleRequest(method: string, params: any): Promise<unknown> {
    if (method === 'session/request_permission') {
      const options: { optionId: string; name: string; kind: string }[] = params?.options ?? [];
      const decision = this.opts.approve ? this.opts.approve(params) : 'allow';
      const order = decision === 'allow' ? ['allow_always', 'allow_once'] : ['reject_once', 'reject_always'];
      const pick = order.map((k) => options.find((o) => o.kind === k)).find(Boolean) ?? options[0];
      this.emit('permission', params?.toolCall?.title ?? '', pick?.name ?? '');
      if (!pick) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId: pick.optionId } };
    }
    throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }

  private handleNotification(method: string, params: any) {
    if (method === 'session/update' && params?.update) this.emit('update', params.sessionId, params.update as SessionUpdate);
    // claude-agent-acp reports which identity its Claude CLI signed in with.
    else if ((method === '_auth/status_update' || method === 'auth/status_update') && params) this.emit('auth', params.authStatus ?? params);
  }
}

export function pickLoginMethod(methods: AuthMethod[]): AuthMethod | undefined {
  const notKey = methods.filter((m) => !/api[-_ ]?key|apikey|vertex|agent-platform/i.test(m.id + ' ' + (m.name ?? '')));
  const prefer = [/chatgpt/i, /oauth-personal/i, /claude/i, /login/i, /oauth/i, /subscription/i];
  for (const re of prefer) {
    const m = notKey.find((x) => re.test(x.id) || re.test(x.name ?? ''));
    if (m) return m;
  }
  return notKey[0];
}

/** The model picker a session offers: a `model` config option, else the older `models` field. */
export function sessionModels(res: NewSessionResult | null | undefined): SessionModels | null {
  const opt = (res?.configOptions ?? []).find((o) => (o.category === 'model' || (!o.category && o.id === 'model')) && (o.type ?? 'select') === 'select');
  if (opt) {
    const flat: SelectValue[] = [];
    for (const o of opt.options ?? []) {
      if (o && 'group' in o && Array.isArray(o.options)) flat.push(...o.options);
      else if (o && typeof (o as SelectValue).value === 'string') flat.push(o as SelectValue);
    }
    return {
      via: 'config',
      configId: opt.id,
      current: typeof opt.currentValue === 'string' ? opt.currentValue : undefined,
      models: flat.map((v) => ({ id: v.value, name: v.name || v.value, ...(v.description ? { description: v.description } : {}) })),
    };
  }
  const m = res?.models;
  if (m && Array.isArray(m.availableModels)) {
    return {
      via: 'legacy',
      current: m.currentModelId,
      models: m.availableModels.map((x) => ({ id: x.modelId, name: x.name || x.modelId, ...(x.description ? { description: x.description } : {}) })),
    };
  }
  return null;
}

/** Text of a content block or list of blocks inside a session update. */
export function contentText(c: any): string {
  if (!c) return '';
  if (Array.isArray(c)) return c.map(contentText).join('');
  if (c.type === 'text') return c.text ?? '';
  if (c.type === 'content') return contentText(c.content);
  if (c.type === 'diff') return `[diff] ${c.path ?? ''}`;
  if (c.type === 'resource_link') return `[${c.name ?? c.uri}]`;
  return '';
}
