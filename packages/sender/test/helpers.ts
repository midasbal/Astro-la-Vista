// Shared by the engine and price tests: a fake backend and a rig around the engine.
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { ExitTicket } from '@astro/chain';
import type { TxSource } from '@astro/chain';
import { Budget } from '../src/budget.ts';
import { Engine } from '../src/engine.ts';
import type { Backend, PreparedSend } from '../src/engine.ts';
import { memoryJournal } from '../src/journal.ts';
import { makeLogger } from '../src/log.ts';
import { SourcePool } from '../src/sources.ts';
import { sourceOf } from '../src/keys.ts';
import type { WalletRef } from '../src/discover.ts';

export const acct = (n: number): string => StrKey.encodeContract(Buffer.alloc(32, n));
export const POOL = acct(100);
export const ASSET = acct(101);
export const ASSET2 = acct(102);
export const POLICY = acct(103);
export const W: WalletRef = { account: acct(1), rule: 1, seenAtLedger: 1 };
export const UNIT = 10_000_000n;

interface Sent {
  asset: string;
  amount: bigint;
  source: string;
  ticket: boolean;
}

export class Fake implements Backend {
  alarms: number[] = [3];
  value = 100n * UNIT;
  withdrawable = 1000n * UNIT;
  held = new Map<string, bigint>();
  refuse: (amount: bigint, n: number) => Error | undefined = () => undefined;
  prepareError: ((n: number, ticket: boolean) => Error | undefined) | undefined;
  verdictZero = false;
  fee = 500_000;
  sent: Sent[] = [];
  observed: string[] = [];
  statusOf: 'success' | 'failed' | 'unknown' = 'success';
  failOnChain = false;
  /** Thrown by the send right after the transaction was signed (and announced), as if the connection dropped or a retry failed. */
  afterSigned: Error | undefined;
  /** The node answers that it did not take the transaction. */
  unsent = false;
  private prepares = 0;
  ledger = 100;
  async latestLedger(): Promise<number> {
    return this.ledger;
  }
  async codeOf(): Promise<string> {
    return 'x';
  }
  async armedOf(): Promise<{ pool: string; guarded: string[] }> {
    return { pool: POOL, guarded: [ASSET, ASSET2] };
  }
  async alarmOf(): Promise<number> {
    return this.alarms.length > 1 ? (this.alarms.shift() as number) : (this.alarms[0] as number);
  }
  async positionOf(_pool: string, _wallet: string, asset: string): Promise<{ value: bigint; withdrawable: bigint }> {
    return { value: this.held.get(asset) ?? (asset === ASSET ? this.value : 0n), withdrawable: this.withdrawable };
  }
  async ticketFor(): Promise<ExitTicket | undefined> {
    return this.verdictZero ? ExitTicket.accept(0, POOL, 'submit', []) : undefined;
  }
  async prepareExit(source: TxSource, _w: WalletRef, _pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend> {
    const n = this.prepares++;
    const error = this.prepareError?.(n, options.ticket !== undefined);
    if (error) throw error;
    return {
      fee: this.fee,
      cap: 2_000_000,
      send: async (onSent) => {
        const refused = this.refuse(amount, n);
        if (refused) throw refused;
        const hash = `hash${this.sent.length + 1}`;
        this.sent.push({ asset, amount, source: source.publicKey(), ticket: options.ticket !== undefined });
        onSent(hash);
        if (this.unsent) {
          onSent(hash, 'unsent');
          throw new Error('send TRY_AGAIN_LATER');
        }
        if (this.afterSigned) throw this.afterSigned;
        if (this.failOnChain) throw new Error('Transaction failed on chain');
        this.held.set(asset, 0n);
        return { hash, ledger: options.ledger + 2, feeCharged: 18_000 };
      },
    };
  }
  async observe(_s: TxSource, _pool: string, asset: string): Promise<void> {
    this.observed.push(asset);
  }
  async txStatus(): Promise<'success' | 'failed' | 'unknown'> {
    return this.statusOf;
  }
}

export function rig(options: { sources?: number; backend?: Fake; limits?: { hour: number; day: number; perWalletPerHour: number } } = {}) {
  const backend = options.backend ?? new Fake();
  const keys = Array.from({ length: options.sources ?? 2 }, () => sourceOf(Keypair.random()));
  const pool = new SourcePool(keys, 100);
  const journal = memoryJournal();
  const lines: string[] = [];
  const engine = new Engine({
    backend,
    sources: pool,
    budget: new Budget(options.limits ?? { hour: 50_000_000, day: 500_000_000, perWalletPerHour: 12 }),
    journal,
    logger: makeLogger((line) => lines.push(line), () => new Date(0)),
    stack: 'stack1',
    pause: async () => undefined,
  });
  const events = (): string[] => lines.map((line) => (JSON.parse(line) as { event: string }).event);
  return { backend, engine, pool, journal, lines, events };
}

