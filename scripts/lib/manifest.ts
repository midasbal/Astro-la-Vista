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
}

export interface Manifest {
  network: string;
  passphrase: string;
  contracts: { exitPolicy?: Deployed; practiceMarket?: Deployed; observer?: Deployed; batchHelper?: Deployed };
  blend?: BlendRecord;
  practice?: PracticeRecord;
}

export const emptyManifest = (passphrase: string): Manifest => ({ network: 'testnet', passphrase, contracts: {} });

/** Reads the manifest. A script that writes passes the network it talks to, and a manifest of another network is refused. */
export function readManifest(path = manifestPath, passphrase?: string): Manifest | undefined {
  if (!existsSync(path)) return undefined;
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  if (passphrase !== undefined && manifest.passphrase !== passphrase) {
    throw new UserError(`The manifest at ${path} is for a different network than the one this script talks to. Nothing was done.`);
  }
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
