// Settings from the environment (or arguments): the same code runs on a hosting service, a server or a laptop. Nothing here is a secret
// except where the key files live; the keys themselves are read from, or made in, `secretsDir`.
import { KEEPER_TIMING, rpcUrlsFrom } from '@astro/chain';
import { DEFAULT_CAP, HARD_CAP } from './discover.ts';
import { DEFAULT_LIMITS } from './budget.ts';
import type { BudgetLimits } from './budget.ts';

export interface SenderConfig {
  /** The primary endpoint (the first of `rpcUrls`). */
  rpcUrl: string;
  /** Every endpoint, primary first (STELLAR_RPC_URLS, else STELLAR_RPC_URL, else the public testnet endpoint). */
  rpcUrls: string[];
  friendbotUrl: string;
  /** Where the bot's wallet lists and journal live (a volume on a hosting service). */
  stateDir: string;
  /** Where the bot's source keys live. */
  secretsDir: string;
  /** The generated app config (the stacks), as a file path. */
  stacksFile: string;
  sources: number;
  maxWallets: number;
  limits: BudgetLimits;
  floorXlm: number;
  /** Wallets that are always served first. */
  priority: string[];
  /** Wallets to serve in addition to the lists and events (for example after the state was lost). */
  extra: string[];
  concurrency: number;
  /** The bot observes one reserve of the practice pool this often (seconds): an on-chain proof that it is alive. */
  livenessSec: number;
  keeper: { everySec: number; firstSec: number; timeoutSec: number; retrySec: number; stateDir: string };
}

const whole = (value: string | undefined, name: string, fallback: number, min: number, max: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
};

const list = (value: string | undefined): string[] => (value ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SenderConfig {
  const xlm = 10_000_000;
  const rpcUrls = rpcUrlsFrom(env);
  return {
    rpcUrl: rpcUrls[0] as string,
    rpcUrls,
    friendbotUrl: env.FRIENDBOT_URL ?? 'https://friendbot.stellar.org',
    stateDir: env.BOT_STATE_DIR ?? './state',
    secretsDir: env.BOT_SECRETS_DIR ?? `${env.BOT_STATE_DIR ?? './state'}/keys`,
    stacksFile: env.BOT_STACKS_FILE ?? 'apps/web/src/generated/app-config.json',
    sources: whole(env.BOT_SOURCES, 'BOT_SOURCES', 16, 1, 32),
    maxWallets: whole(env.BOT_MAX_WALLETS, 'BOT_MAX_WALLETS', DEFAULT_CAP, 1, HARD_CAP),
    limits: {
      hour: whole(env.BOT_HOUR_XLM, 'BOT_HOUR_XLM', DEFAULT_LIMITS.hour / xlm, 1, 100_000) * xlm,
      day: whole(env.BOT_DAY_XLM, 'BOT_DAY_XLM', DEFAULT_LIMITS.day / xlm, 1, 1_000_000) * xlm,
      perWalletPerHour: whole(env.BOT_WALLET_PER_HOUR, 'BOT_WALLET_PER_HOUR', DEFAULT_LIMITS.perWalletPerHour, 1, 1000),
    },
    floorXlm: whole(env.BOT_FLOOR_XLM, 'BOT_FLOOR_XLM', 100, 1, 100_000),
    priority: list(env.BOT_PRIORITY_WALLETS),
    extra: list(env.BOT_EXTRA_WALLETS),
    concurrency: whole(env.BOT_CONCURRENCY, 'BOT_CONCURRENCY', 16, 1, 64),
    livenessSec: whole(env.BOT_LIVENESS_SEC, 'BOT_LIVENESS_SEC', 300, 30, 3600),
    keeper: {
      everySec: whole(env.BOT_KEEPER_EVERY_SEC, 'BOT_KEEPER_EVERY_SEC', KEEPER_TIMING.periodSec, 300, 86_400),
      firstSec: whole(env.BOT_KEEPER_FIRST_SEC, 'BOT_KEEPER_FIRST_SEC', 60, 5, 3600),
      timeoutSec: whole(env.BOT_KEEPER_TIMEOUT_SEC, 'BOT_KEEPER_TIMEOUT_SEC', KEEPER_TIMING.passTimeoutSec, 60, 3600),
      retrySec: whole(env.BOT_KEEPER_RETRY_SEC, 'BOT_KEEPER_RETRY_SEC', KEEPER_TIMING.retrySec, 60, 3600),
      stateDir: env.KEEPER_STATE_DIR ?? `${env.BOT_STATE_DIR ?? './state'}/keeper`,
    },
  };
}
