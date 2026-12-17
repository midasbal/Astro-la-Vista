// Reaching the network through more than one RPC endpoint. A read that fails because an endpoint could not be reached (no answer, a timeout,
// a 5xx or 429, an empty answer) goes to the next endpoint. An answer from an endpoint that says "no" (a JSON-RPC error such as a failed
// simulation, an HTTP 4xx) is an answer and is never retried elsewhere. A signed transaction is submitted to one endpoint; if that call
// fails in transit it may still have been taken, so every endpoint is asked for its hash first, and only a hash nobody knows is submitted
// again (the same signed transaction, which the network treats as one transaction whichever way it arrives).
import { rpc } from '@stellar/stellar-sdk';

/**
 * The default endpoint: the Stellar Development Foundation's public testnet RPC. A second endpoint is an option, never a default: the only
 * public second one found (Gateway.fm's) is listed in the Stellar docs' provider table but no public page says it needs no account or key or
 * states its rate limit (its own docs speak of API keys from an admin portal), so it is used only when named in `STELLAR_RPC_URLS`.
 */
export const DEFAULT_RPC_URLS: readonly string[] = ['https://soroban-testnet.stellar.org'];

/**
 * The endpoints to use, first is the primary: `STELLAR_RPC_URLS` (comma separated) if set, else the single `STELLAR_RPC_URL`, else the
 * defaults. Every entry must be an https URL; duplicates are dropped; at most four are used.
 */
export function rpcUrlsFrom(env: Record<string, string | undefined>): string[] {
  const list = env['STELLAR_RPC_URLS']?.trim();
  const single = env['STELLAR_RPC_URL']?.trim();
  const raw = list ? list.split(',') : single ? [single] : [...DEFAULT_RPC_URLS];
  const urls: string[] = [];
  for (const entry of raw) {
    const text = entry.trim();
    if (text === '') continue;
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new Error('An RPC endpoint in STELLAR_RPC_URLS or STELLAR_RPC_URL is not a URL.');
    }
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') throw new Error('An RPC endpoint must be an https URL.');
    const clean = text.replace(/\/+$/, '');
    if (!urls.includes(clean)) urls.push(clean);
  }
  if (urls.length === 0) throw new Error('STELLAR_RPC_URLS names no endpoint.');
  return urls.slice(0, 4);
}

/** The JSON-RPC code of an internal server error. */
export const INTERNAL_ERROR = -32603;

/** True when the failure says nothing about the request itself: the endpoint could not be reached, was too slow, or was in trouble. */
export function isTransportFailure(error: unknown): boolean {
  // a JSON-RPC error object: the endpoint answered. Most answers are final (invalid params, a failed simulation), but -32603 is the server's own
  // "internal error" (for example "could not query captive core"), which says nothing about the request and is tried again and elsewhere.
  if (typeof error === 'object' && error !== null && !(error instanceof Error)) return (error as { code?: unknown }).code === INTERNAL_ERROR;
  if (!(error instanceof Error)) return false;
  const status = (error as { response?: { status?: number } }).response?.status;
  if (status !== undefined) return status >= 500 || status === 429 || status === 408;
  const text = `${error.name} ${error.message} ${String((error as { cause?: unknown }).cause ?? '')}`;
  return /fetch failed|timeout of|TimeoutError|AbortError|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket|network|UND_ERR|Cannot convert undefined or null|Unexpected token|Unexpected end of JSON|invalid json|maxContentLength/i.test(text);
}

const COOL_MS = 30_000;
const SWEEPS = 2;
const SWEEP_PAUSE_MS = 400;

export interface FailoverOptions {
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  /** Told when a read moved on from an endpoint (never carries the URL's query, which may hold a key). */
  onFailover?: (from: string, error: unknown) => void;
}

type Method = (...args: unknown[]) => Promise<unknown>;

/**
 * One object that behaves like `rpc.Server` and spreads its calls over several of them, in order. An endpoint that just failed is tried
 * last for 30 seconds. With one server it is that server, unchanged.
 */
export function failover(servers: rpc.Server[], names: string[] = servers.map((_, i) => `endpoint ${i + 1}`), options: FailoverOptions = {}): rpc.Server {
  if (servers.length === 0) throw new Error('At least one RPC server is needed.');
  if (servers.length === 1) return servers[0] as rpc.Server;
  const now = options.now ?? Date.now;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const coolUntil = new Map<number, number>();
  const order = (): number[] => {
    const all = servers.map((_, i) => i);
    const warm = all.filter((i) => (coolUntil.get(i) ?? 0) <= now());
    return [...warm, ...all.filter((i) => !warm.includes(i))];
  };
  const failed = (index: number, error: unknown): void => {
    coolUntil.set(index, now() + COOL_MS);
    options.onFailover?.(names[index] ?? `endpoint ${index + 1}`, error);
  };

  /** Runs `call` on each endpoint in turn until one gives an answer (or an answer that is "no"); a few sweeps when all are out of reach. */
  async function overAll<T>(call: (server: rpc.Server, index: number) => Promise<T>): Promise<T> {
    let last: unknown;
    for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
      for (const index of order()) {
        try {
          return await call(servers[index] as rpc.Server, index);
        } catch (error) {
          if (!isTransportFailure(error)) throw error;
          last = error;
          failed(index, error);
        }
      }
      if (sweep < SWEEPS - 1) await pause(SWEEP_PAUSE_MS);
    }
    throw last;
  }

  async function sendTransaction(tx: Parameters<rpc.Server['sendTransaction']>[0]): Promise<rpc.Api.SendTransactionResponse> {
    const hash = Buffer.from(tx.hash()).toString('hex');
    let last: unknown;
    const tried = new Set<number>();
    for (const index of order()) {
      try {
        return await (servers[index] as rpc.Server).sendTransaction(tx);
      } catch (error) {
        if (!isTransportFailure(error)) throw error;
        last = error;
        failed(index, error);
        tried.add(index);
      }
      // the call failed in transit: it may have been taken. Ask every endpoint for this hash before the same transaction goes anywhere else.
      for (const asking of order()) {
        try {
          const known = await (servers[asking] as rpc.Server).getTransaction(hash);
          if (known.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
            return { status: 'PENDING', hash, latestLedger: known.latestLedger, latestLedgerCloseTime: known.latestLedgerCloseTime } as rpc.Api.SendTransactionResponse;
          }
        } catch (error) {
          if (!isTransportFailure(error)) throw error;
          failed(asking, error);
        }
      }
    }
    throw last;
  }

  async function pollTransaction(hash: string, poll: { attempts?: number } = {}): Promise<rpc.Api.GetTransactionResponse> {
    const attempts = poll.attempts ?? 30;
    let result = await overAll((server) => server.getTransaction(hash));
    for (let i = 1; i < attempts && result.status === rpc.Api.GetTransactionStatus.NOT_FOUND; i += 1) {
      await pause(1000);
      result = await overAll((server) => server.getTransaction(hash));
    }
    return result;
  }

  return new Proxy(servers[0] as rpc.Server, {
    get(primary, property, receiver) {
      if (property === 'sendTransaction') return sendTransaction;
      if (property === 'pollTransaction') return pollTransaction;
      const value = Reflect.get(primary, property, receiver) as unknown;
      if (typeof value !== 'function' || typeof property === 'symbol' || property === 'constructor') return value;
      // every other method of the server is a read (or an upload of nothing): over all endpoints in turn
      return (...args: unknown[]) => overAll((server) => (((server as unknown as Record<string, Method>)[property] as Method).apply(server, args)));
    },
  });
}

export interface RetryOptions {
  /** Tries in all for one read (default 3). */
  tries?: number;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  /** No new try starts after a read has taken this long in all (default 25 seconds), so a slow node is not waited on three times over. */
  budgetMs?: number;
}

/** 400 ms, then 1.2 s: a busy or restarting node usually answers by then. */
const RETRY_PAUSES_MS = [400, 1_200] as const;

/**
 * The same server, with every read tried again when it failed in a way that says nothing about the request (see `isTransportFailure`: no
 * answer, a timeout, a 5xx or 429, or the node's own JSON-RPC internal error -32603). A read that was answered "no" (a failed simulation, invalid
 * parameters) is never repeated. `sendTransaction` is left alone: it has its own care (failover asks for the hash before sending again).
 */
export function retrying(server: rpc.Server, options: RetryOptions = {}): rpc.Server {
  const tries = options.tries ?? 3;
  const now = options.now ?? Date.now;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const budgetMs = options.budgetMs ?? 25_000;
  return new Proxy(server, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== 'function' || typeof property === 'symbol' || property === 'constructor' || property === 'sendTransaction') return value;
      return async (...args: unknown[]) => {
        const started = now();
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await (value as Method).apply(target, args);
          } catch (error) {
            if (attempt + 1 >= tries || !isTransportFailure(error) || now() - started > budgetMs) throw error;
            await pause(RETRY_PAUSES_MS[Math.min(attempt, RETRY_PAUSES_MS.length - 1)] as number);
          }
        }
      };
    },
  });
}

/**
 * An `rpc.Server` for these endpoints: with one it is that server, with several it fails over (see `failover`). Each call times out after
 * 20 or 30 seconds, and a read that failed in transit is tried again twice (see `retrying`).
 */
export function makeServer(urls: readonly string[], options: FailoverOptions = {}): rpc.Server {
  const timeout = urls.length > 1 ? 20_000 : 30_000;
  const servers = urls.map((url) => new rpc.Server(url, { timeout, allowHttp: url.startsWith('http://') }));
  const names = urls.map((url) => new URL(url).host);
  return retrying(failover(servers, names, options));
}
