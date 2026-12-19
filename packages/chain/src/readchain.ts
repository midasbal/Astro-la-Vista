// The chain connection the site's pages read with.
//
//  - Reads need no account lookup: the network simulates a read as any valid address with sequence 0, so each read is one request instead of
//    three (an account lookup is two requests of its own).
//  - `viewAt` says the ledger the node answered at, and `readSnapshot` reads several things at once and says whether they were all read at the
//    same ledger, and not older than a ledger this page has already seen (a node that is a ledger or two behind answers with the state from
//    before a transaction that has already been reported done). A read that fails either test is made again.
import { Operation, scValToNative } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { Chain } from './chain.ts';
import { UserError } from './errors.ts';

/** The newest ledger this page has seen in any answer or any finished transaction. A read at an older ledger is stale. */
let floor = 0;
export const noteLedger = (ledger: number | undefined): void => {
  if (ledger !== undefined && Number.isInteger(ledger) && ledger > floor) floor = ledger;
};
export const ledgerFloor = (): number => floor;
/** For tests. */
export const resetLedgerFloor = (): void => {
  floor = 0;
};

export class ReadChain extends Chain {
  /** A read as `source`, with the ledger the node answered at. One request. */
  async viewAt<T = unknown>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<{ value: T; ledger: number }> {
    const sim = await this.simulateDirect(Operation.invokeContractFunction({ contract, function: fn, args }), source);
    if (!('result' in sim) || !sim.result) throw new UserError(`${fn} on ${contract} returned nothing`);
    return { value: scValToNative(sim.result.retval) as T, ledger: sim.latestLedger };
  }

  /** Same answers as `Chain.view`, without the account lookup in front of every read. */
  override async view<T = unknown>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    return (await this.viewAt<T>(source, contract, fn, args)).value;
  }

  /** A view of this same connection that writes down the ledger of every read made through it. Reads made through `this` are not recorded. */
  recorder(): { chain: ReadChain; ledgers: number[] } {
    const ledgers: number[] = [];
    const parent = this;
    const chain = Object.create(parent) as ReadChain;
    chain.viewAt = async function <T>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []) {
      const answer = await parent.viewAt<T>(source, contract, fn, args);
      ledgers.push(answer.ledger);
      return answer;
    };
    return { chain, ledgers };
  }
}

/** What a set of reads says about itself. */
export interface SnapshotTrust {
  /** The newest ledger any of the reads was made at (the ledger the snapshot is "at"), or undefined when no read said one. */
  ledger: number | undefined;
  /** The oldest. */
  lowest: number | undefined;
  /** All reads at one ledger, and not older than one already seen. */
  consistent: boolean;
}

/** Pure: whether reads at these ledgers make one snapshot, given the newest ledger already seen. */
export function judgeLedgers(ledgers: readonly number[], seen: number): SnapshotTrust {
  if (ledgers.length === 0) return { ledger: undefined, lowest: undefined, consistent: true };
  const high = Math.max(...ledgers);
  const low = Math.min(...ledgers);
  return { ledger: high, lowest: low, consistent: low === high && high >= seen };
}

export interface Snapshot<T> extends SnapshotTrust {
  value: T;
}

export interface SnapshotOptions {
  /** How many times the reads are made at most (default 4). */
  tries?: number;
  /** Milliseconds between tries (default 700). */
  waitMs?: number;
  pause?: (ms: number) => Promise<void>;
  /** Also reject a snapshot at a ledger older than this (the ledger of a transaction that was just reported done). */
  atLeast?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes `work` (a set of reads made together, through the chain it is given) until they are one snapshot: every read at the same ledger,
 * and no older than any ledger this page has seen. After the last try the newest attempt is returned with `consistent: false`, so the page can say so.
 */
export async function readSnapshot<T>(chain: Chain, work: (chain: Chain) => Promise<T>, options: SnapshotOptions = {}): Promise<Snapshot<T>> {
  const tries = options.tries ?? 4;
  const wait = options.pause ?? sleep;
  let last: Snapshot<T> | undefined;
  let failure: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const recorded = chain instanceof ReadChain ? chain.recorder() : undefined;
    try {
      const value = await work(recorded?.chain ?? chain);
      const trust = judgeLedgers(recorded?.ledgers ?? [], Math.max(ledgerFloor(), options.atLeast ?? 0));
      last = { value, ...trust };
      noteLedger(trust.ledger);
      if (trust.consistent) return last;
    } catch (error) {
      failure = error;
    }
    if (attempt < tries) await wait(options.waitMs ?? 700);
  }
  if (last === undefined) throw failure;
  return last;
}
