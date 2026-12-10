import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
  checkWallet?: { id: string; armedRule: number };
}

export interface Manifest {
  network: string;
  passphrase: string;
  contracts: { exitPolicy?: Deployed; practiceMarket?: Deployed; observer?: Deployed; batchHelper?: Deployed };
  blend?: BlendRecord;
  practice?: PracticeRecord;
}

export const emptyManifest = (passphrase: string): Manifest => ({ network: 'testnet', passphrase, contracts: {} });

export function readManifest(path = manifestPath): Manifest | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Manifest) : undefined;
}

export const serialize = (manifest: Manifest): string => `${JSON.stringify(manifest, null, 2)}\n`;

/** Writes the manifest only when its content differs. Returns whether it changed. */
export function writeManifest(manifest: Manifest, path = manifestPath): boolean {
  const text = serialize(manifest);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  writeFileSync(path, text);
  return true;
}
