import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Networks } from '@stellar/stellar-sdk';
import { rpcUrlsFrom } from '@astro/chain';
import { UserError } from './log.ts';
import { repoRoot } from './paths.ts';

/** Where the scripts talk to. Every value has a public testnet default; the environment can override it. */
export interface Network {
  name: 'testnet';
  passphrase: string;
  /** The primary endpoint (the first of `rpcUrls`). */
  rpcUrl: string;
  /** Every endpoint, primary first (STELLAR_RPC_URLS, else STELLAR_RPC_URL, else the two public testnet endpoints). */
  rpcUrls: string[];
  /** Read-only, for Blend's published oracle adapter bytecode. */
  mainnetRpcUrl: string;
  friendbotUrl: string;
  faucetUrl: string;
  secretsDir: string;
}

/** Keys never live inside the repository, whatever the environment says. */
function secretsDirOutsideRepo(env: NodeJS.ProcessEnv): string {
  const dir = resolve(env.SECRETS_DIR ?? join(homedir(), 'astro-secrets'));
  const fromRepo = relative(repoRoot, dir);
  const outside = fromRepo === '..' || fromRepo.startsWith(`..${sep}`) || isAbsolute(fromRepo);
  if (!outside) {
    throw new UserError('SECRETS_DIR points inside the repository. Keys must live outside it, for example in ~/astro-secrets.');
  }
  return dir;
}

export function loadNetwork(env: NodeJS.ProcessEnv = process.env): Network {
  const rpcUrls = rpcUrlsFrom(env);
  return {
    name: 'testnet',
    passphrase: Networks.TESTNET,
    rpcUrl: rpcUrls[0] as string,
    rpcUrls,
    mainnetRpcUrl: env.MAINNET_RPC_URL ?? 'https://rpc.lightsail.network/',
    friendbotUrl: env.FRIENDBOT_URL ?? 'https://friendbot.stellar.org',
    faucetUrl: env.FAUCET_URL ?? 'https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com',
    secretsDir: secretsDirOutsideRepo(env),
  };
}

// KNOWN (the contracts of others, as published by their owners) lives in @astro/chain, where the browser code can read it too.
export { KNOWN } from '@astro/chain';

/** Practice pool settings. Both factors are 0.90, seven decimals. */
export const PRACTICE = {
  poolName: 'astro-practice',
  riskFactor: 9_000_000,
  marketRoundSeconds: 60,
  /** The live adapter's own age limit and base, which the practice adapter is built with. */
  adapterMaxAgeSeconds: 900,
  /** How far a price may move between two rounds before the adapter answers "no price", in percent. XLM and the stable coin copy the live adapter. */
  maxDeviation: { XLM: 60, PRAC: 20, USDC: 20, BTC: 20, ETH: 20, SOL: 20, ADA: 20, LINK: 20 } as Record<string, number>,
  /** Reserves other than the practice token, with the symbol the price feed knows them by. */
  reflectorSymbols: { XLM: 'XLM', TBTC: 'BTC', TETH: 'ETH', TSOL: 'SOL', TADA: 'ADA', TLNK: 'LINK', TUSD: 'USDC' },
} as const;

/**
 * Blend's published testnet wasm, by hash: the pool factory, backstop and pool of v2.1, the emitter, and the Comet
 * factory and Comet pool of the backstop token. The hashes are Blend's own (blend-utils and its testnet deployment); the
 * bytes are read from the ledger and checked against them, never rebuilt.
 */
export const BLEND_WASM = {
  factory: '31328050548831f63d2b72e37bcfd0bb7371b7907135755dbe09ed434d755ca9',
  backstop: 'c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2',
  pool: 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e',
  emitter: '438a5528cff17ede6fe515f095c43c5f15727af17d006971485e52462e7e7b89',
  cometFactory: 'bf7adb09076853eb3aa569278754111d86e161e35e7dc6a984ecde2b9d6700ae',
  comet: 'd735c3395f59510172cf5cf838823a1389b97cfec6bf24e580e9bd77d2b3e687',
} as const;

const UNIT = 10_000_000n;

/**
 * Stack 2: our own Blend instance with practice tokens only. Sizes come from the model run (notes/24 section 1): the
 * backstop holds every Comet LP token, which puts its threshold at 2.0e11, above the alarm 6 line (3e10) and far above
 * the level at which Blend makes the pool Active (1e7) and under which Blend defaults (3).
 */
export const STACK2 = {
  /** Practice tokens, issued by the operator. */
  tokens: ['PBLND', 'PUSDC', 'PCOL'] as const,
  quote: 'QUSD',
  poolBaseName: 'astro-s2',
  marketRoundSeconds: 60,
  comet: { blnd: 2_000_000n * UNIT, usdc: 12_500n * UNIT, weights: [8_000_000n, 2_000_000n], swapFee: 30_000n },
  /** LP tokens in the backstop behind each run's pool. */
  backstopLp: 100n * UNIT,
  /** The line from alarm.rs: alarm 6 fires when the backstop, after Blend's auction for the debt, would be under it. */
  warningLine: 30_000_000_000n,
  /** Markets: the collateral market is thin on purpose (one token against one quote token, as the Stack 1 market), the stable one is deep. */
  markets: { collateralSeed: UNIT, stableSeed: 1_000n * UNIT },
  /** Price move that makes the adapter answer "no price" for a round, in percent. */
  maxDeviation: { PCOL: 10, PUSDC: 20 } as Record<string, number>,
  /** Reserve settings: c = l = 0.9 for both; PUSDC may be borrowed up to 99 percent of its supply. */
  reserve: { factor: 9_000_000, pusdcMaxUtil: 9_900_000 },
} as const;
