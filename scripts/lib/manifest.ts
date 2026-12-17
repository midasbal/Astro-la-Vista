import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { UserError } from './log.ts';
import { manifestPath } from './paths.ts';

export interface Tools {
  stellarCli: string;
  rustc: string;
  node: string;
  stellarSdk: string;
}

/** A contract this project deployed. */
export interface Deployed {
  id: string;
  wasmHash: string;
  wasmBytes: number;
  deployedAtLedger: number;
  tools: Tools;
  /** The constructor arguments, as strings. */
  constructorArgs: Record<string, string | number>;
}

export interface BlendRecord {
  factory: string;
  backstop: string;
  cometLp: string;
  /** Wasm hashes of the contracts as they were when recorded. */
  wasmHashes: Record<string, string>;
}

export interface PracticeRecord {
  operator: string;
  poolAdmin: string;
  trader: string;
  feePayer: string;
  assets: Record<string, string>;
  adapter?: { id: string; wasmHash: string; sourceContract: string };
  pool?: { id: string; wasmHash: string; reserves: { asset: string; index: number; cFactor: number; lFactor: number }[] };
  /** The account whose own faucet allocation backs the pool in Blend's backstop. */
  coverProvider?: string;
  /** Accounts that have had their one faucet allocation. The faucet is never asked for a second one. */
  faucetAllocated?: string[];
  /** The wallet that reads alarm 0, and the pool and policy its exit rule was armed on. */
  checkWallet?: { id: string; armedRule: number; pool?: string; policy?: string };
  /** A smart wallet of ours that is never armed and holds a little XLM and practice USDC: `check-live` simulates a visitor's supply and arm for it, sending nothing. */
  probeWallet?: { id: string };
  /** The public keys of the bot's paying accounts (the `keys` lines of its first start). `check-live` reads their balances; never a secret. */
  botSources?: string[];
}

/** One pool of Stack 2, made for one run: every attack leaves its pool with bad debt, so each run has its own. */
export interface Stack2Pool {
  run: number;
  id: string;
  wasmHash: string;
  reserves: { asset: string; index: number; cFactor: number; lFactor: number }[];
  /** The wallet that reads alarm 0 on this pool, and the rule it was armed with. */
  checkWallet?: { id: string; armedRule: number };
}

/**
 * Stack 2: our own instance of Blend's contracts (their published bytes), with practice tokens only. Stack 1 is the
 * top level of the manifest and is not touched by anything recorded here.
 */
export interface Stack2Record {
  /** The default run: the pool new wallets on the site use, and the one scripts use unless told otherwise. It must be one of the served runs. */
  run: number;
  /**
   * The runs the exit bot and the keeper serve, listed by hand: a run is watched only when it is named here (the damaged runs are
   * never named). Every one must have a pool in `pools`, and the default run must be among them.
   */
  served?: number[];
  accounts: { lender: string; borrower: string; attacker: string; filler: string };
  /** Practice tokens (PBLND, PUSDC, PCOL, and QUSD from Stack 1 as the quote). */
  tokens: Record<string, string>;
  blend: {
    cometFactory: string;
    comet: string;
    emitter: string;
    /** False when the emitter's initialize failed in simulation: the real emitter code is deployed but never initialized, and says so in the notes. */
    emitterInitialized: boolean;
    factory: string;
    backstop: string;
    /** Wasm hashes of the Blend contracts as deployed, to be equal to Blend's published ones. */
    wasmHashes: Record<string, string>;
  };
  markets: { collateral: string; stable: string };
  adapter?: { id: string; wasmHash: string; sourceContract: string };
  observer?: Deployed;
  exitPolicy?: Deployed;
  pools: Stack2Pool[];
}

export interface Manifest {
  network: string;
  passphrase: string;
  contracts: { exitPolicy?: Deployed; practiceMarket?: Deployed; observer?: Deployed; batchHelper?: Deployed };
  blend?: BlendRecord;
  practice?: PracticeRecord;
  stack2?: Stack2Record;
  /** The two practice accounts the site's server signs with (public keys only; their secrets live in the hosting service's variables). */
  practiceControls?: { jumper: string; dispenser: string; cover2?: string };
}

/** The served runs of Stack 2, checked: a list, no repeats, every run has a pool, the default run is in it. Throws a plain message otherwise. */
export function servedRunsOf(stack2: Stack2Record): number[] {
  const served = stack2.served;
  if (!Array.isArray(served) || served.length === 0) throw new UserError('The deployment record names no served Stack 2 runs ("stack2.served" must list the runs the bot and the keeper serve, for example [4, 5, 6]).');
  const seen = new Set<number>();
  for (const run of served) {
    if (!Number.isInteger(run) || run < 1) throw new UserError(`"stack2.served" holds ${String(run)}, which is not a run number.`);
    if (seen.has(run)) throw new UserError(`"stack2.served" names run ${run} twice.`);
    seen.add(run);
    if (!stack2.pools.some((pool) => pool.run === run)) throw new UserError(`"stack2.served" names run ${run}, which has no pool in the deployment record.`);
  }
  if (!seen.has(stack2.run)) throw new UserError(`The default Stack 2 run ${stack2.run} is not among the served runs (${served.join(', ')}): add it to "stack2.served" or choose a served run as the default.`);
  return [...served];
}

/** The runs to serve for a Stack 2 record held in memory: the checked list when there is one, otherwise only the default run. */
export const servedRunsIn = (stack2: Stack2Record): number[] => (stack2.served === undefined ? [stack2.run] : servedRunsOf(stack2));

export const emptyManifest = (passphrase: string): Manifest => ({ network: 'testnet', passphrase, contracts: {} });

/** Reads the manifest. A script that writes passes the network it talks to, and a manifest of another network is refused. */
export function readManifest(path = manifestPath, passphrase?: string): Manifest | undefined {
  if (!existsSync(path)) return undefined;
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  if (passphrase !== undefined && manifest.passphrase !== passphrase) {
    throw new UserError(`The manifest at ${path} is for a different network than the one this script talks to. Nothing was done.`);
  }
  if (manifest.stack2 !== undefined) servedRunsOf(manifest.stack2);
  return manifest;
}

export const serialize = (manifest: Manifest): string => `${JSON.stringify(manifest, null, 2)}\n`;

/** Writes the manifest only when its content differs. Returns whether it changed. */
export function writeManifest(manifest: Manifest, path = manifestPath): boolean {
  const text = serialize(manifest);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  // a temporary file then a rename: an interrupted write cannot leave half a manifest
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
  return true;
}
