import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Address, Asset, Keypair, Operation, StrKey, hash, xdr } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import type { Tools } from './manifest.ts';
import { BLEND_WASM } from './config.ts';
import { wasmPath } from './paths.ts';
import { UserError } from './log.ts';

export const sha256 = (bytes: Uint8Array): Buffer => createHash('sha256').update(bytes).digest();

export function loadWasm(crate: string): Buffer {
  try {
    return readFileSync(wasmPath(crate));
  } catch {
    throw new UserError(`${wasmPath(crate)} is missing. Build first with: stellar contract build`);
  }
}

function version(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: 'utf8' }).split('\n')[0]?.trim() ?? 'unknown';
  } catch {
    return 'unavailable';
  }
}

export function toolVersions(): Tools {
  const sdk = JSON.parse(readFileSync(new URL('../../node_modules/@stellar/stellar-sdk/package.json', import.meta.url), 'utf8')) as { version: string };
  return {
    stellarCli: version('stellar', ['--version']),
    rustc: version('rustc', ['--version']),
    node: process.version,
    stellarSdk: sdk.version,
  };
}

/** The most a code upload may cost, in stroops (30 XLM). */
const UPLOAD_FEE_CAP = 300_000_000;

/** Uploads wasm unless its code is already on the ledger. */
export async function ensureWasm(chain: Chain, source: Keypair, wasm: Buffer, label: string): Promise<{ hash: Buffer; uploaded: boolean }> {
  const wasmHash = sha256(wasm);
  if (await chain.codeExists(wasmHash)) return { hash: wasmHash, uploaded: false };
  // the rent of a large code entry is the whole cost, and a few XLM on testnet where XLM is free
  await chain.send(source, Operation.uploadContractWasm({ wasm }), { label: `upload ${label}`, maxFee: UPLOAD_FEE_CAP });
  return { hash: wasmHash, uploaded: true };
}

/** Fingerprint of constructor arguments, so a change of arguments gives a different address. */
export const fingerprint = (args: xdr.ScVal[]): string => sha256(Buffer.from(args.map((a) => a.toXDR('base64')).join('|'))).toString('hex');

/** The same label, code and arguments always give the same address for one deployer. */
export function contractSalt(label: string, wasmHash: Buffer, args: xdr.ScVal[]): Buffer {
  return sha256(Buffer.from(`astro-la-vista/${label}/${wasmHash.toString('hex')}/${fingerprint(args)}`));
}

/** A salt that depends on the label alone, for contracts whose address must be known before their arguments are. */
export const fixedSalt = (label: string): Buffer => sha256(Buffer.from(`astro-la-vista/${label}/fixed`));

export function contractIdFor(passphrase: string, deployer: string, salt: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

export interface EnsuredContract {
  id: string;
  deployed: boolean;
  ledger?: number;
}

/** Deploys the contract at its deterministic address unless something is already there. */
export async function ensureContract(
  chain: Chain,
  deployer: Keypair,
  label: string,
  wasmHash: Buffer,
  constructorArgs: xdr.ScVal[],
  fixed?: Buffer,
): Promise<EnsuredContract> {
  const salt = fixed ?? contractSalt(label, wasmHash, constructorArgs);
  const id = contractIdFor(chain.network.passphrase, deployer.publicKey(), salt);
  if (await chain.contractExists(id)) return { id, deployed: false };
  const result = await chain.send(
    deployer,
    Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash, constructorArgs, salt }),
    { label: `deploy ${label}` },
  );
  return { id, deployed: true, ledger: result.ledger };
}

/** Deploys the contract of a classic asset unless it exists. Its address follows from the asset alone. */
export async function ensureAssetContract(chain: Chain, source: Keypair, asset: Asset): Promise<{ id: string; deployed: boolean }> {
  const id = asset.contractId(chain.network.passphrase);
  if (await chain.contractExists(id)) return { id, deployed: false };
  await chain.send(source, Operation.createStellarAssetContract({ asset }), { label: `asset ${asset.getCode()}`, quiet: true });
  return { id, deployed: true };
}

/** Blend's published wasm by name: its bytes are read from the ledger (read only) and must hash to Blend's published value. */
export async function blendWasm(chain: Chain, name: keyof typeof BLEND_WASM): Promise<Buffer> {
  const published = BLEND_WASM[name];
  const bytes = Buffer.from(await chain.server.getContractWasmByHash(Buffer.from(published, 'hex')));
  if (sha256(bytes).toString('hex') !== published) throw new UserError(`The ledger's code for Blend's ${name} does not hash to Blend's published ${published}. Nothing was deployed.`);
  return bytes;
}
