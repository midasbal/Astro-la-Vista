// The browser's throwaway account: a fresh key, funded by friendbot, kept in local storage and reused until its balance is low. It
// holds testnet lumens that are worth nothing and it is only ever the transaction source (it pays fees) and the sender of the one
// small funding transfer. It signs nothing else: `approve` refuses everything that would use its own authority for anything more.
import { Address, Keypair, scValToNative } from '@stellar/stellar-sdk';
import { UserError, hostCallOf } from '@astro/chain';
import type { Chain, TxSource } from '@astro/chain';
import type { Operation } from '@stellar/stellar-sdk';

/** The part of `localStorage` the throwaway uses. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const THROWAWAY_STORAGE_KEY = 'astro.throwaway.v1';
const UNIT = 10_000_000n;
/** Below this many lumens the throwaway is replaced by a fresh one (friendbot gives 10,000). */
export const LOW_BALANCE_XLM = 50;
/** The most the throwaway may send to a wallet in one funding transfer. */
export const MAX_FUNDING_STROOPS = 1_000n * UNIT;

export type ThrowawayPlan = 'create' | 'fund' | 'reuse' | 'replace';

/** What to do with a stored key, from whether there is one and what the account holds (`undefined`: the account does not exist). */
export function planThrowaway(stored: boolean, balanceXlm: number | undefined): ThrowawayPlan {
  if (!stored) return 'create';
  if (balanceXlm === undefined) return 'fund';
  return balanceXlm < LOW_BALANCE_XLM ? 'replace' : 'reuse';
}

export class Throwaway implements TxSource {
  readonly keypair: Keypair;
  private readonly xlm: string;

  private constructor(keypair: Keypair, xlm: string) {
    this.keypair = keypair;
    this.xlm = xlm;
  }

  publicKey(): string {
    return this.keypair.publicKey();
  }

  sign(hash: Uint8Array): Uint8Array {
    return this.keypair.sign(hash as Buffer);
  }

  /**
   * Called by the send pipeline with the final operation before it signs. The throwaway may be the source of any call that someone
   * else authorizes (it only pays), and may authorize exactly one thing itself: a lumen transfer of at most `MAX_FUNDING_STROOPS`
   * from itself to a contract address. A source account credential on anything else is refused.
   */
  approve(operation: Operation.InvokeHostFunction): void {
    const own = (operation.auth ?? []).filter((entry) => entry.credentials.type === 'sorobanCredentialsSourceAccount');
    const call = hostCallOf(operation.func);
    if (call !== undefined && call.contract === this.xlm && call.fn === 'transfer') {
      const [from, to, amount] = call.args.map((arg) => scValToNative(arg) as unknown);
      const fine = from === this.publicKey() && typeof to === 'string' && to.startsWith('C') && typeof amount === 'bigint' && amount > 0n && amount <= MAX_FUNDING_STROOPS && call.args.length === 3;
      if (fine) {
        // its own authority covers exactly this call and nothing under it
        for (const entry of own) {
          const root = entry.rootInvocation;
          const rootCall = root.function.type === 'sorobanAuthorizedFunctionTypeContractFn' ? root.function.contractFn : undefined;
          if (root.subInvocations.length > 0 || rootCall === undefined || String(rootCall.functionName) !== 'transfer' || Address.fromScAddress(rootCall.contractAddress).toString() !== this.xlm) {
            throw new UserError('The throwaway account authorizes only the plain funding transfer, nothing under it.');
          }
        }
        return;
      }
      if (own.length > 0 || from === this.publicKey()) throw new UserError('The throwaway account only sends one small lumen transfer to a wallet; this transfer is not that.');
      return;
    }
    if (own.length > 0) throw new UserError('The throwaway account only pays fees and sends the small funding transfer. It was asked to authorize something else, so nothing was signed.');
  }

  /**
   * The throwaway stored in `store`: reused while it holds enough, replaced when it runs low, made and funded when there is none.
   * `xlm` is the lumen asset contract (the one thing the throwaway may transfer).
   */
  static async open(store: KeyValueStore, chain: Chain, xlm: string): Promise<Throwaway> {
    let secret: string | null = null;
    try {
      secret = store.getItem(THROWAWAY_STORAGE_KEY);
    } catch {
      secret = null; // storage blocked: a fresh key is used for this visit only
    }
    let keypair: Keypair | undefined;
    if (secret !== null) {
      try {
        keypair = Keypair.fromSecret(secret);
      } catch {
        keypair = undefined;
      }
    }
    const balance = keypair === undefined ? undefined : await chain.xlmBalance(keypair.publicKey());
    const plan = planThrowaway(keypair !== undefined, balance);
    if (plan === 'reuse') return new Throwaway(keypair as Keypair, xlm);
    const fresh = plan === 'fund' ? (keypair as Keypair) : Keypair.random();
    await chain.friendbot(fresh.publicKey());
    // stored only after friendbot funded it, so a failed funding leaves no useless key behind
    if (plan !== 'fund') {
      try {
        store.setItem(THROWAWAY_STORAGE_KEY, fresh.secret());
      } catch {
        /* storage blocked: the key lives for this visit only */
      }
    }
    return new Throwaway(fresh, xlm);
  }
}
