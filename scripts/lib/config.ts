import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Networks } from '@stellar/stellar-sdk';
import { UserError } from './log.ts';
import { repoRoot } from './paths.ts';

/** Where the scripts talk to. Every value has a public testnet default; the environment can override it. */
export interface Network {
  name: 'testnet';
  passphrase: string;
  rpcUrl: string;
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
  return {
    name: 'testnet',
    passphrase: Networks.TESTNET,
    rpcUrl: env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org',
    mainnetRpcUrl: env.MAINNET_RPC_URL ?? 'https://rpc.lightsail.network/',
    friendbotUrl: env.FRIENDBOT_URL ?? 'https://friendbot.stellar.org',
    faucetUrl: env.FAUCET_URL ?? 'https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com',
    secretsDir: secretsDirOutsideRepo(env),
  };
}

/** Contracts that belong to others, as published by their owners. Recorded values live in the manifest. */
export const KNOWN = {
  /** Blend v2.1 on testnet, from Blend's own network configuration. */
  blendFactory: 'CBZXXYZKUENGUY3BZMA57Z4IZSV2DFT32NDXIHCGCG76677HPWSJ73PS',
  blendBackstop: 'CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI',
  /** The price adapter of the live mainnet pool, whose bytecode is installed for the practice pool (read only). */
  mainnetAdapter: 'CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS',
  /** Reflector's testnet exchange feed. */
  reflectorFeed: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
  /** Reflector's testnet feed of Stellar DEX prices, by contract address. It lists the testnet XLM contract. Read only. */
  reflectorDexFeed: 'CA2NWEPNC6BD5KELGJDVWWTXUE7ASDKTNQNL6DN3TGBVWFEWSVVGMUAF',
  /** The OpenZeppelin smart account wasm and the passkey verifier it is deployed with. */
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  passkeyVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
} as const;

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
