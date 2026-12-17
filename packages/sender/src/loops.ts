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

export interface ScheduleOptions {
  /** Pause before the first run. */
  firstMs: number;
  /** From the START of one run to the start of the next: the schedule is anchored, so how long a run takes does not stretch it. */
  everyMs: number;
  /** After a run that threw, or that asked for it, the next run starts this long after the failed one ENDED, when that is sooner than the schedule. */
  retryMs: number;
  signal: AbortSignal;
  onError?: (error: unknown) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

/**
 * Runs `work` on an anchored schedule until `signal` aborts: the next run starts `everyMs` after the last one STARTED (at once when a run took
 * longer than that). A run that fails (it throws, or returns `{ failed: true }`) is tried again after `retryMs` instead of waiting out the
 * period; a run that goes well sets the schedule from its own start. Runs never overlap.
 */
export async function runOnSchedule(work: () => Promise<void | { failed: boolean }>, options: ScheduleOptions): Promise<void> {
  const nap = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  await nap(options.firstMs, options.signal);
  while (!options.signal.aborted) {
    const started = now();
    let failed = false;
    try {
      failed = (await work())?.failed === true;
    } catch (error) {
      failed = true;
      options.onError?.(error);
    }
    const ended = now();
    const next = failed ? Math.min(started + options.everyMs, ended + options.retryMs) : started + options.everyMs;
    await nap(Math.max(0, next - ended), options.signal);
  }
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
  /** How many lines the child printed (its words are not kept, except what `capture` asks for). */
  lines: number;
  /** Only with `capture`: the last line that matched, and the last few lines, each cut and cleaned of anything that is not plain text. */
  matched?: string;
  tail?: string[];
}

/** What a caller may keep of a child's words: the last line that matches `match`, and the last `tail` lines. Nothing else is kept. */
export interface Capture {
  match?: RegExp;
  tail?: number;
}

const MAX_LINE = 300;

/** Splits a stream into lines (a line may arrive in pieces), cleans each to plain text and hands it on. */
function lineReader(onLine: (line: string) => void): { push: (chunk: Buffer) => void; flush: () => void } {
  let partial = '';
  const note = (raw: string): void => {
    const line = raw.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, MAX_LINE);
    if (line !== '') onLine(line);
  };
  return {
    push(chunk) {
      partial += chunk.toString('utf8');
      for (let at = partial.indexOf('\n'); at >= 0; at = partial.indexOf('\n')) {
        note(partial.slice(0, at));
        partial = partial.slice(at + 1);
      }
      if (partial.length > 4 * MAX_LINE) partial = partial.slice(-4 * MAX_LINE);
    },
    flush() {
      note(partial);
      partial = '';
    },
  };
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
 * seconds later, stopped (SIGKILL). Its output is counted and dropped, except what `capture` names (the last line that matches a shape, and a short tail of plain text lines): the caller decides what of that is ever written.
 */
export function runChild(command: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number; signal: AbortSignal; graceMs?: number; capture?: Capture }): Promise<ChildResult> {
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
    const capture = options.capture;
    let matched: string | undefined;
    const tail: string[] = [];
    const reader = (): ReturnType<typeof lineReader> =>
      lineReader((line) => {
        if (capture?.match?.test(line)) matched = line;
        if (capture?.tail) {
          tail.push(line);
          if (tail.length > capture.tail) tail.shift();
        }
      });
    const readers = capture ? [reader(), reader()] : [];
    if (readers[0] && readers[1]) {
      child.stdout.on('data', readers[0].push);
      child.stderr.on('data', readers[1].push);
    }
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
      for (const r of readers) r.flush();
      resolve({ code, signal, ms: Date.now() - started, timedOut, lines, ...(capture ? { ...(matched !== undefined ? { matched } : {}), tail: [...tail] } : {}) });
    };
    child.on('close', finish);
    // the pipes can stay open if a grandchild holds them; the child's own end is enough after a short grace
    child.on('exit', (code, signal) => void setTimeout(() => finish(code, signal), 2000).unref());
  });
}
