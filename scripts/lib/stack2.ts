// What the scripts that use Stack 2 (our own Blend instance, practice tokens only) share: the addresses it must have,
// the threshold arithmetic of Blend's backstop, trustlines, a look into a contract's own storage, and wallets.
import { Asset, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';
import { Chain, addr, instanceKey, struct, u32, u64, vec } from './chain.ts';
import { BLEND_WASM, STACK2 } from './config.ts';
import { contractIdFor, contractSalt, fixedSalt } from './deploy.ts';
import { loadSecretJson, saveSecretJson } from './keys.ts';
import { UserError } from './log.ts';
import { SoftWallet, newSoftPasskey } from './wallet.ts';
import type { SoftPasskey } from './wallet.ts';

const SCALAR_7 = 10_000_000n;
const THRESHOLD_PC = 10n ** 25n;

/** Blend's `calc_pool_backstop_threshold` (and alarm.rs `backstop_threshold`): whole BLND to the fourth, times whole USDC, over 100,000 to the fifth. */
export function backstopThreshold(blnd: bigint, usdc: bigint): bigint {
  const b = blnd / SCALAR_7;
  const u = usdc / SCALAR_7;
  return (b * b * b * b * u * SCALAR_7) / THRESHOLD_PC;
}

export const label = {
  cometFactory: 'stack2-comet-factory',
  comet: 'stack2-comet',
  emitter: 'stack2-emitter',
  factory: 'stack2-factory',
  backstop: 'stack2-backstop',
  adapter: 'stack2-oracle-adapter',
  market: 'practice-market',
  observer: 'observer',
  policy: 'exit-policy',
} as const;

export interface IdInputs {
  passphrase: string;
  operator: string;
  poolAdmin: string;
  /** Practice token contracts: PBLND, PUSDC, PCOL, and the quote QUSD. */
  tokens: Record<string, string>;
  /** Wasm hashes (hex) of the contracts we deploy ourselves. Blend's come from `BLEND_WASM`. */
  hashes: { market: string; adapter: string; observer: string; policy: string };
  /** The Comet pool, which the Comet factory returns when it makes it. */
  comet: string;
}

export interface Stack2Ids {
  cometFactory: string;
  emitter: string;
  factory: string;
  backstop: string;
  collateralMarket: string;
  stableMarket: string;
  adapter: string;
  observer: string;
  policy: string;
}

const hex = (value: string): Buffer => Buffer.from(value, 'hex');
const bytes = (value: Buffer): xdr.ScVal => xdr.ScVal.scvBytes(value);

/** The factory's constructor argument: where the pool factory finds the backstop, the BLND token and the pool code. */
export const factoryArgs = (backstop: string, blnd: string): xdr.ScVal[] => [struct({ backstop: addr(backstop), blnd_id: addr(blnd), pool_hash: bytes(hex(BLEND_WASM.pool)) })];

/** The backstop's constructor arguments, in the order of its signature. */
export const backstopArgs = (comet: string, emitter: string, blnd: string, usdc: string, factory: string): xdr.ScVal[] => [addr(comet), addr(emitter), addr(blnd), addr(usdc), addr(factory), vec([])];

/**
 * The addresses Stack 2's contracts must have. Deployment is deterministic in the deployer, the label, the code and the
 * constructor arguments, so a contract with other arguments cannot sit at one of these. The pool factory has a salt of its
 * label alone (the backstop's arguments name it, and its own arguments name the backstop), so its constructor arguments are
 * checked against its own storage instead (`factoryStorageProblems`).
 */
export function stack2Ids(input: IdInputs): Stack2Ids {
  const { passphrase, operator, poolAdmin, tokens, hashes, comet } = input;
  const at = (deployer: string, name: string, wasm: string, args: xdr.ScVal[]): string => contractIdFor(passphrase, deployer, contractSalt(name, hex(wasm), args));
  const cometFactory = at(operator, label.cometFactory, BLEND_WASM.cometFactory, []);
  const emitter = at(operator, label.emitter, BLEND_WASM.emitter, []);
  const factory = contractIdFor(passphrase, operator, fixedSalt(label.factory));
  const backstop = at(operator, label.backstop, BLEND_WASM.backstop, backstopArgs(comet, emitter, tokens['PBLND'] as string, tokens['PUSDC'] as string, factory));
  const marketArgs = (token: string): xdr.ScVal[] => [addr(token), addr(tokens['QUSD'] as string), u32(STACK2.marketRoundSeconds)];
  const collateralMarket = at(operator, label.market, hashes.market, marketArgs(tokens['PCOL'] as string));
  const stableMarket = at(operator, label.market, hashes.market, marketArgs(tokens['PUSDC'] as string));
  const adapter = at(poolAdmin, label.adapter, hashes.adapter, adapterArgs(poolAdmin));
  const observer = at(operator, label.observer, hashes.observer, [addr(factory), addr(backstop)]);
  const policy = at(operator, label.policy, hashes.policy, [addr(factory), addr(backstop), addr(observer), vec([])]);
  return { cometFactory, emitter, factory, backstop, collateralMarket, stableMarket, adapter, observer, policy };
}

/** The adapter's constructor arguments: admin, base (the dollar), seven decimals, the live adapter's age limit of 900 seconds. */
export function adapterArgs(admin: string): xdr.ScVal[] {
  return [addr(admin), vec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol('USD')]), u32(7), u64(900)];
}

/** A contract's own instance storage, decoded, or undefined if it has none. */
export async function instanceStorage(chain: Chain, id: string): Promise<Record<string, unknown> | undefined> {
  const found = await chain.entry(instanceKey(id));
  if (found?.value.type !== 'contractData') return undefined;
  const value = found.value.contractData.val;
  if (value.type !== 'scvContractInstance') return undefined;
  const storage = value.instance.storage;
  if (!storage) return {};
  const out: Record<string, unknown> = {};
  for (const entry of storage) out[JSON.stringify(scValToNative(entry.key), (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))] = scValToNative(entry.val);
  return out;
}

/** A stored value as text: bytes as hex, big numbers as decimals. */
const text = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v === 'bigint') return String(v);
    if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex');
    // a Buffer reaches the replacer already turned into its JSON form
    if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'Buffer' && Array.isArray((v as { data?: unknown }).data)) return Buffer.from((v as { data: number[] }).data).toString('hex');
    return v;
  });

/** What the pool factory's own storage must say: our backstop, our BLND stand-in, and Blend's published pool code. */
export function factoryStorageProblems(storage: Record<string, unknown> | undefined, backstop: string, blnd: string): string[] {
  if (!storage) return ['the factory has no instance storage'];
  const joined = text(storage);
  const problems: string[] = [];
  if (!joined.includes(backstop)) problems.push(`the factory does not name ${backstop} as its backstop`);
  if (!joined.includes(blnd)) problems.push(`the factory does not name ${blnd} as its BLND token`);
  if (!joined.includes(BLEND_WASM.pool)) problems.push("the factory's pool code is not Blend's published pool wasm");
  return problems;
}

export async function hasTrustline(chain: Chain, account: Keypair, asset: Asset): Promise<boolean> {
  const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: account.xdrAccountId(), asset: asset.toTrustLineXDRObject() }));
  return (await chain.entry(key)) !== undefined;
}

/** A wallet for a named purpose on Stack 2: its software passkey is kept in the secrets directory, so a second run finds the same wallet. No XLM is needed (the fee payer pays). */
export async function stack2Wallet(chain: Chain, feePayer: Keypair, name: string): Promise<SoftWallet> {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new UserError('A wallet name is lower case letters, digits and hyphens only (at most 40).');
  const file = `${name}-passkey.json`;
  const stored = loadSecretJson<SoftPasskey>(chain.network.secretsDir, file);
  const passkey = stored ?? newSoftPasskey();
  if (!stored) saveSecretJson(chain.network.secretsDir, file, passkey);
  return (await SoftWallet.create(chain, feePayer, passkey)).wallet;
}
