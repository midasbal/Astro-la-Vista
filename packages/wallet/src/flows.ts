// The browser flows as plain functions over a chain, a fee source and a signer, so the page and the Node test run the very same code:
// deploy a wallet, resolve a sign-in, fund a wallet, prepare a payment. Each stays inside the fee ceiling of the library's `basic` flow.
import { StrKey } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, DEPLOYERS, UserError, addr, i128, standardRestore, walletAddress, walletAddresses } from '@astro/chain';
import type { Chain, TxResult, TxSource } from '@astro/chain';
import { verifyAssertion, assertionProblems } from './assertion.ts';
import type { Assertion } from './assertion.ts';
import { readRuleZero } from './rule0.ts';
import { MAX_FUNDING_STROOPS } from './throwaway.ts';
import { SmartWallet } from './smart-wallet.ts';
import type { PreparedCall } from './smart-wallet.ts';
import type { PasskeySigner } from './signer.ts';

const UNIT = 10_000_000n;
/** The most the page may move in one payment from a wallet (the funding cap lives with the throwaway that sends it). */
export const MAX_PAYMENT_STROOPS = 100n * UNIT;

export interface FlowEnv {
  chain: Chain;
  /** Pays the fees (the browser's throwaway; in Node tests a funded key). */
  payer: TxSource;
  /** The lumen asset contract. */
  xlm: string;
}

/** What a read-only flow needs: a chain, and the account to read as (the public deployer unless told otherwise; reads need an address, not funds). */
export interface ReadEnv {
  chain: Chain;
  viewer?: string;
  /** The deployers wallets may have been made under, the current one first (the library's list unless a test names its own). */
  deployers?: readonly string[];
}

/** Lumens typed by a person ("1", "0.5", "12.3456789") as stroops. Only plain decimals with at most 7 places; anything else is refused. */
export function parseLumens(text: string): bigint {
  const match = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (match === null) throw new UserError('Type an amount of lumens as a plain number, such as 1 or 0.5 (at most 7 decimals).');
  return BigInt(match[1] as string) * UNIT + BigInt((match[2] ?? '').padEnd(7, '0'));
}

/** An amount of any seven-decimal token typed by a person, as stroops: the same plain decimals as `parseLumens`, worded for any token. */
export function parseAmount(text: string): bigint {
  try {
    return parseLumens(text);
  } catch {
    throw new UserError('Type an amount as a plain number, such as 1 or 0.5 (at most 7 decimals).');
  }
}

const checkAmount = (stroops: bigint, max: bigint): void => {
  if (stroops <= 0n || stroops > max) throw new UserError(`The amount must be more than 0 and at most ${Number(max / UNIT)} lumens.`);
};

/** The address a credential id derives to on this network, under the public deployer. */
export const addressOf = (chain: Chain, credentialId: Uint8Array): string => walletAddress(chain.network.passphrase, credentialId);

/**
 * Creates the wallet of a passkey: the public deployer authorizes the deployment, the payer pays, and rule 0 is read afterwards. An
 * address that someone else deployed first is refused here, before the caller can be offered a way to fund it.
 */
export async function deployWallet(env: FlowEnv, deployer: TxSource, signer: PasskeySigner): Promise<{ wallet: SmartWallet; created: boolean; hash?: string }> {
  return await SmartWallet.deploy(env.chain, deployer, signer, { payer: env.payer, flow: 'basic' });
}

const NO_WALLET = 'There is no wallet at this address.';
const KEY_MISMATCH = 'The passkey does not match the wallet it points to.';

/**
 * The wallet of a credential: the address under each known deployer is tried in order, the current deployer first, and the first one
 * where a wallet of ours exists whose rule 0 names exactly this credential is used. An address that holds something else (a contract
 * someone else put there, a wallet with another signer) does not hide a wallet of the owner under another deployer; if no address works,
 * the first refusal other than "no wallet" is the answer, else the answer is that there is no wallet.
 */
export async function findWallet(
  env: ReadEnv,
  credentialId: Uint8Array,
  /** Judges the key rule 0 holds (sign-in checks the assertion against it); a wallet whose key is not accepted is a refusal like any other. */
  accept: (publicKey: Uint8Array) => Promise<boolean> = async () => true,
): Promise<{ address: string; verdict: Awaited<ReturnType<typeof readRuleZero>> }> {
  const addresses = walletAddresses(env.chain.network.passphrase, credentialId, env.deployers ?? DEPLOYERS);
  let refusal: { address: string; verdict: Awaited<ReturnType<typeof readRuleZero>> } | undefined;
  for (const address of addresses) {
    const verdict = await readRuleZero(env.chain, env.viewer ?? DEPLOYER_ADDRESS, address, { credentialId });
    if (verdict.ok && (await accept(verdict.publicKey))) return { address, verdict };
    const seen = verdict.ok ? { address, verdict: { ok: false as const, reason: KEY_MISMATCH } } : verdict.reason === NO_WALLET ? undefined : { address, verdict };
    refusal ??= seen;
  }
  return refusal ?? { address: addresses[0] as string, verdict: { ok: false, reason: NO_WALLET } };
}

/**
 * Signs in: the credential the user picked derives to an address; the wallet must exist and rule 0 must name exactly that credential;
 * the assertion must verify against the public key rule 0 holds. Returns the address and the key; nothing else is trusted.
 */
export async function resolveSignIn(env: ReadEnv, signIn: { credentialId: Uint8Array; challenge: Uint8Array; rpId: string; assertion: Assertion }): Promise<{ address: string; publicKey: Uint8Array }> {
  const { address, verdict } = await findWallet(env, signIn.credentialId, (publicKey) => verifyAssertion(signIn.assertion, publicKey));
  if (!verdict.ok) throw new UserError(verdict.reason === NO_WALLET ? 'There is no wallet for this passkey yet. Create one first.' : verdict.reason);
  const problems = await assertionProblems(signIn.assertion, { challenge: signIn.challenge, rpId: signIn.rpId });
  if (problems.length > 0) throw new UserError(`The sign-in was refused: ${problems.join('; ')}.`);
  if (!(await verifyAssertion(signIn.assertion, verdict.publicKey))) throw new UserError(KEY_MISMATCH);
  return { address, publicKey: verdict.publicKey };
}

const isStellarAddress = (value: string): boolean => StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);

/** The payer sends lumens to a wallet (a contract address, which friendbot cannot fund). Capped at `MAX_FUNDING_STROOPS`. */
export async function fundWallet(env: FlowEnv, wallet: string, stroops: bigint): Promise<TxResult> {
  checkAmount(stroops, MAX_FUNDING_STROOPS);
  if (!StrKey.isValidContract(wallet)) throw new UserError('Only a wallet address can be funded.');
  return env.chain.invoke(env.payer, env.xlm, 'transfer', [addr(env.payer.publicKey()), addr(wallet), i128(stroops)], {
    label: 'fund the wallet',
    flow: 'basic',
    allowRestore: standardRestore([env.xlm, wallet]),
  });
}

/** The first tap of a payment from the wallet: simulated and under its ceiling, nothing signed. `confirm()` is the second. */
export async function preparePayment(env: FlowEnv, wallet: SmartWallet, to: string, stroops: bigint): Promise<PreparedCall> {
  checkAmount(stroops, MAX_PAYMENT_STROOPS);
  if (!isStellarAddress(to)) throw new UserError('That is not a Stellar address.');
  if (to === wallet.address) throw new UserError('The wallet cannot pay itself.');
  return await wallet.prepareCall(env.payer, env.xlm, 'transfer', [addr(wallet.address), addr(to), i128(stroops)], 0, true, {
    label: 'payment',
    flow: 'basic',
    allowRestore: standardRestore([env.xlm, wallet.address]),
  });
}

/** A signed-in wallet: the library's wallet object for an address whose rule 0 was already checked against this passkey. */
export function connectWallet(env: ReadEnv, address: string, signer: PasskeySigner): Promise<SmartWallet> {
  return SmartWallet.connect(env.chain, address, signer, env.viewer ?? DEPLOYER_ADDRESS);
}
