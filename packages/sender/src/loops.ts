// Small pieces for the service's second and third loops: a repeating job that never overlaps itself, a sleep that stops when told, and a
// child process that is always stopped (by time, by the signal, or when the parent leaves).
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

/** Waits `ms`, or less if `signal` aborts. Resolves either way, never rejects. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export interface EveryOptions {
  /** Pause before the first run. */
  firstMs: number;
  /** Pause between the end of one run and the start of the next. */
  everyMs: number;
  signal: AbortSignal;
  /** Called with whatever `work` throws; the loop goes on. */
  onError?: (error: unknown) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Runs `work` again and again until `signal` aborts. Runs never overlap, and a failing run does not stop the loop. */
export async function runEvery(work: () => Promise<void>, options: EveryOptions): Promise<void> {
  const nap = options.sleep ?? abortableSleep;
  await nap(options.firstMs, options.signal);
  while (!options.signal.aborted) {
    try {
      await work();
    } catch (error) {
      options.onError?.(error);
    }
    await nap(options.everyMs, options.signal);
  }
}

export interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  ms: number;
  timedOut: boolean;
  /** How many lines the child printed (its words are not kept). */
  lines: number;
}

/** Every child started here, so the parent can stop them all when it leaves. */
const children = new Set<ChildProcess>();

/** Signals the child and everything it started: each child leads its own process group, so a grandchild cannot outlive it. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

export const killChildren = (signal: NodeJS.Signals = 'SIGKILL'): void => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) signalGroup(child, signal);
};
process.on('exit', () => killChildren('SIGKILL'));

/**
 * Runs a program to the end and tells how it went. After `timeoutMs`, or when `signal` aborts, it is asked to stop (SIGTERM) and, ten
 * seconds later, stopped (SIGKILL). Its output is counted and dropped: only the service's own fixed log lines are ever written.
 */
export function runChild(command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number; signal: AbortSignal; graceMs?: number }): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let timedOut = false;
    let lines = 0;
    const child = spawn(command, [...args], { env: options.env ?? process.env, ...(options.cwd ? { cwd: options.cwd } : {}), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    children.add(child);
    const count = (chunk: Buffer): void => {
      for (const byte of chunk) if (byte === 10) lines += 1;
    };
    child.stdout.on('data', count);
    child.stderr.on('data', count);
    let hardKill: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      signalGroup(child, 'SIGTERM');
      hardKill ??= setTimeout(() => signalGroup(child, 'SIGKILL'), options.graceMs ?? 10_000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal.addEventListener('abort', stop, { once: true });
    if (options.signal.aborted) stop();
    child.on('error', (error) => {
      clearTimeout(timer);
      if (hardKill) clearTimeout(hardKill);
      children.delete(child);
      reject(error);
    });
    let finished = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (hardKill) clearTimeout(hardKill);
      options.signal.removeEventListener('abort', stop);
      children.delete(child);
      // whatever the child left running in its group is stopped too
      signalGroup(child, 'SIGKILL');
      resolve({ code, signal, ms: Date.now() - started, timedOut, lines });
    };
    child.on('close', finish);
    // the pipes can stay open if a grandchild holds them; the child's own end is enough after a short grace
    child.on('exit', (code, signal) => void setTimeout(() => finish(code, signal), 2000).unref());
  });
}
