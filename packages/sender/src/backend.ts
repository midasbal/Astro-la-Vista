// The real backend: reads through one-request simulations, exits through `StrangerWallet`, observations through the product's own
// `observeReserves`. Only the contracts of the served stack are ever named.
import type { contract } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { Chain, REQ, acceptedExit, addr, positionOf, readContextFor, request, servedPools, stackForPool, u32 } from '@astro/chain';
import type { ChainNetwork, ExitTicket, StackConfig, TxSource } from '@astro/chain';
import { StrangerWallet, observeReserves } from '@astro/wallet';
import type { ArmedInfo, WalletRef } from './discover.ts';
import type { Backend, PreparedSend } from './engine.ts';

/** A chain whose `view` is one request (`read`): every reader of the chain library then costs half as much. Reads only; sends are unchanged. */
export class DirectChain extends Chain {
  override async view<T = unknown>(_source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    return this.read<T>(contract, fn, args);
  }
}

export const directChain = (network: ChainNetwork, options: ConstructorParameters<typeof Chain>[1] = {}): DirectChain => new DirectChain(network, options);

/** The policy's own refusal that a wallet is not armed (its error 4). */
const NOT_INSTALLED = 4;

export class ChainBackend implements Backend {
  private readonly chain: Chain;
  private readonly stack: StackConfig;
  private readonly stacks: readonly StackConfig[];
  private readonly spec: contract.Spec;
  private readonly policy: string;
  /** Every pool this stack serves: the default run's and the other served runs'. */
  private readonly pools: ReadonlySet<string>;
  private readonly observer: string;
  private readonly helper: string | undefined;

  constructor(chain: Chain, stack: StackConfig, stacks: readonly StackConfig[], spec: contract.Spec) {
    if (stack.policy === undefined || stack.pool === undefined || stack.observer === undefined) throw new Error(`${stack.id} is not set up: it needs a policy, a pool and an observer.`);
    this.chain = chain;
    this.stack = stack;
    this.stacks = stacks;
    this.spec = spec;
    this.policy = stack.policy;
    this.pools = new Set(servedPools(stack));
    this.observer = stack.observer;
    this.helper = stack.helper;
  }

  private ctx() {
    return readContextFor(this.chain, this.stack, 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF');
  }

  latestLedger(): Promise<number> {
    return this.chain.latestLedger();
  }

  codeOf(account: string): Promise<string | undefined> {
    return this.chain.wasmHashOf(account);
  }

  async armedOf(wallet: WalletRef): Promise<ArmedInfo | 'not-installed'> {
    try {
      const armed = await this.chain.read<{ pool: string; guarded: string[] }>(this.policy, 'armed', [addr(wallet.account), u32(wallet.rule)]);
      return { pool: armed.pool, guarded: armed.guarded };
    } catch (error) {
      if ((error as { codes?: number[] }).codes?.includes(NOT_INSTALLED)) return 'not-installed';
      throw error;
    }
  }

  async alarmOf(wallet: WalletRef): Promise<number> {
    // always a plain number, whatever type the node's decoder gives
    return Number(await this.chain.read<number | bigint>(this.policy, 'alarm', [addr(wallet.account), u32(wallet.rule)]));
  }

  async positionOf(pool: string, wallet: string, asset: string): Promise<{ value: bigint; withdrawable: bigint }> {
    this.own(pool, asset);
    const held = await positionOf(this.ctx(), pool, wallet, asset);
    return { value: held.value, withdrawable: held.stats.withdrawable };
  }

  async ticketFor(wallet: WalletRef, pool: string, asset: string, amount: bigint): Promise<ExitTicket | undefined> {
    this.own(pool, asset);
    return acceptedExit(this.ctx(), wallet.account, wallet.rule, pool, [request(REQ.withdraw, asset, amount)]);
  }

  async prepareExit(source: TxSource, wallet: WalletRef, pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend> {
    this.own(pool, asset);
    // the code hash was checked when the wallet was admitted; every exit is also checked by the policy and the account itself on chain
    const stranger = await StrangerWallet.open(this.chain, wallet.account, this.spec, { checkCode: false });
    let told: ((hash: string, state?: 'unsent') => void) | undefined;
    const prepared = await stranger.prepareExit(source, {
      pool,
      asset,
      amount,
      rule: wallet.rule,
      ledger: options.ledger,
      ...(options.ticket ? { ticket: options.ticket } : {}),
      restorable: [this.policy, this.observer, ...(this.helper ? [this.helper] : [])],
      // told before the transaction is submitted (it may reach the network from then on), and again if the node did not take it
      onSigned: (hash) => told?.(hash),
      onUnsent: (hash) => told?.(hash, 'unsent'),
    });
    return {
      fee: prepared.fee,
      cap: prepared.cap,
      send: async (onSent) => {
        told = onSent;
        const tx = await prepared.send();
        return { hash: tx.hash, ledger: tx.ledger, feeCharged: tx.feeCharged };
      },
    };
  }

  rentScale(): Promise<number> {
    return this.chain.rentScale();
  }

  async observe(source: TxSource, pool: string, asset: string): Promise<void> {
    this.own(pool, asset);
    // the stack as seen through this pool (its run and reserves), so that the observation names this run's pool
    const through = stackForPool(this.stack, pool);
    if (through === undefined) throw new Error(`The pool ${pool} is not one this stack serves.`);
    await observeReserves({ chain: this.chain, stack: through, stacks: this.stacks, payer: source }, [asset]);
  }

  async txStatus(hash: string): Promise<'success' | 'failed' | 'unknown'> {
    const found = await this.chain.server.getTransaction(hash);
    if (found.status === 'SUCCESS') return 'success';
    if (found.status === 'FAILED') return 'failed';
    return 'unknown';
  }

  /** Only this stack's served pools and its assets are ever named in a call. */
  private own(pool: string, asset: string): void {
    if (!this.pools.has(pool)) throw new Error(`The pool ${pool} is not a pool this stack serves.`);
    if (!Object.values(this.stack.assets).includes(asset)) throw new Error(`The asset ${asset} is not one of ${this.stack.id}'s reserve assets.`);
  }
}
