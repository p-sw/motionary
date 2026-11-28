import { spawn, type SpawnOptions } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Called with each output line (stdout and stderr). */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  /** Kill after this many ms. */
  timeoutMs?: number;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export const isWin = process.platform === 'win32';

/** Kills a child and, on POSIX, its whole process group. */
export function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (isWin) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
}

export function spawnOpts(extra: SpawnOptions = {}): SpawnOptions {
  // npx and other .cmd shims need a shell on Windows; a process group lets us kill helpers on POSIX.
  return { shell: isWin, detached: !isWin, windowsHide: true, ...extra };
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('aborted'));
    const child = spawn(cmd, args, spawnOpts({ cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] }));
    let stdout = '';
    let stderr = '';
    const lines = (stream: 'stdout' | 'stderr') => {
      let buf = '';
      return (chunk: Buffer) => {
        const s = chunk.toString();
        if (stream === 'stdout') stdout += s;
        else stderr += s;
        if (stdout.length > 4e6) stdout = stdout.slice(-2e6);
        if (stderr.length > 4e6) stderr = stderr.slice(-2e6);
        if (!opts.onLine) return;
        buf += s;
        const parts = buf.split(/\r?\n|\r/);
        buf = parts.pop() ?? '';
        for (const p of parts) if (p.trim()) opts.onLine(p, stream);
      };
    };
    child.stdout!.on('data', lines('stdout'));
    child.stderr!.on('data', lines('stderr'));
    const onAbort = () => killTree(child.pid);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = opts.timeoutMs ? setTimeout(onAbort, opts.timeoutMs) : null;
    child.on('error', (e: any) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(e.code === 'ENOENT' ? new Error(`실행 파일을 찾을 수 없습니다: ${cmd}`) : e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(new Error('aborted'));
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** Runs and throws with the stderr tail on a non-zero exit. */
export async function runOk(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) {
    const tail = (r.stderr || r.stdout).trim().split('\n').slice(-12).join('\n');
    throw new Error(`${cmd} 실패 (코드 ${r.code})\n${tail}`);
  }
  return r;
}
