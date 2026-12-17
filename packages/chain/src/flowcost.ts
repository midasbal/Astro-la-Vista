// The visitor path: can a visitor really do the main actions, and at what price against our fee ceilings?
//
// Every flow is simulated for a probe wallet of ours (nothing is signed or sent) and its fee, worked out the way the site works it out before
// it asks for a tap (the simulation's resource fee plus the 100,000 stroop inclusion bid), is set against the flow's ceiling at the network's
// storage price (`capFor`, `rent.ts`). Notes/46 explains why: the arming fee tripled in six days because the network's rent price rose,
// and nothing we ran noticed until a visitor would have.
import { Operation } from '@stellar/stellar-sdk';
import { capFor } from './chain.ts';
import type { Chain, Flow } from './chain.ts';
import type { Check } from './health.ts';
import { againstReference } from './rent.ts';
import type { RentStatus } from './rent.ts';
import { addr, i128, u32 } from './scval.ts';
import type { StackConfig } from './stack.ts';

/** What the site adds to the simulated resource fee as the bid to be included (the same number as `INCLUSION_BID` in the wallet package; a test keeps them equal). */
export const PROBE_INCLUSION_BID = 100_000;

/**
 * A new wallet pays more for its first supply and arm than the probe wallet, whose own entries were already extended: on Dec 17 the same
 * call simulated at 13.53M stroops for a wallet that had just been made and 10.71M for the probe afterwards (1.26 times). The check judges
 * the probe's fee times this, because every visitor's wallet is new.
 */
export const NEW_WALLET_FACTOR = 1.3;

/** A flow is called close to its ceiling from this share of it. */
export const WARN_SHARE = 0.8;

/** The share of the network's storage target from which the check warns (the price then rises quickly) and fails (above it the price is many times higher). */
export const RENT_WARN_PERCENT = 90;
export const RENT_FAIL_PERCENT = 100;

export interface FlowReading {
  /** For example "supply and arm". */
  flow: string;
  /** For example "Stack 1". */
  where: string;
  /** Which ceiling it is held to. */
  ceiling: Flow;
  /** Stroops the site would show (resource fee plus the inclusion bid), or undefined when the simulation failed. */
  fee?: number;
  /** Plain words about why the simulation failed. */
  error?: string;
  /** Whether a brand new wallet pays more than the probe (the first supply and arm). */
  newWalletExtra?: boolean;
}

const lumens = (stroops: number): string => (stroops / 1e7).toFixed(2);

/** A failed simulation, in one short line. */
const shortError = (error: unknown): string => {
  const text = error instanceof Error ? error.message : typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error);
  return text.replace(/\s+/g, ' ').slice(0, 160);
};

export interface ProbeTarget {
  stack: Pick<StackConfig, 'id' | 'label' | 'pool' | 'policy' | 'observer' | 'helper' | 'assets'>;
  /** The probe wallet: a smart wallet of ours that holds `symbol` and is not armed. */
  wallet: string;
  /** The reserve a visitor supplies on this stack ("XLM" on Stack 1, "PUSDC" on Stack 2). */
  symbol: string;
  amount: bigint;
  /** With `payment`: the token and a contract that receives it, to simulate a plain payment from the probe wallet. */
  payment?: { token: string; to: string; amount: bigint };
}

/** Simulates one call and returns the fee the site would show, or the words of its failure. */
async function simulateFee(chain: Chain, contract: string, fn: string, args: ReturnType<typeof addr>[]): Promise<{ fee: number } | { error: string }> {
  try {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract, function: fn, args }));
    return { fee: Number(sim.minResourceFee) + PROBE_INCLUSION_BID };
  } catch (error) {
    return { error: shortError(error) };
  }
}

/** Simulates the main visitor flows for each target. Sends nothing. */
export async function probeFlows(chain: Chain, targets: readonly ProbeTarget[]): Promise<FlowReading[]> {
  const out: FlowReading[] = [];
  for (const target of targets) {
    const { stack } = target;
    const where = stack.id === 'stack1' ? 'Stack 1' : 'Stack 2';
    const asset = stack.assets[target.symbol];
    const helper = stack.helper;
    if (asset === undefined || helper === undefined || stack.pool === undefined || stack.policy === undefined || stack.observer === undefined) {
      out.push({ flow: 'supply and arm', where, ceiling: 'arming', error: `the stack record has no ${target.symbol} reserve or no helper` });
      continue;
    }
    const arm = await simulateFee(chain, helper, 'supply_and_arm', [addr(target.wallet), addr(stack.pool), addr(asset), i128(target.amount), addr(stack.policy), u32(0)]);
    out.push({ flow: 'supply and arm', where, ceiling: 'arming', newWalletExtra: true, ...arm });
    const observe = await simulateFee(chain, stack.observer, 'observe', [addr(stack.pool), addr(asset)]);
    out.push({ flow: 'observation', where, ceiling: 'observation', ...observe });
    if (target.payment !== undefined) {
      const pay = await simulateFee(chain, target.payment.token, 'transfer', [addr(target.wallet), addr(target.payment.to), i128(target.payment.amount)]);
      out.push({ flow: 'payment', where, ceiling: 'basic', ...pay });
    }
  }
  return out;
}

/** The check "visitor path", pure. `rent` is the network's storage price, or undefined when it could not be read. */
export function judgeVisitorPath(readings: readonly FlowReading[], rent: RentStatus | undefined): Check {
  const name = 'visitor path';
  if (readings.length === 0) return { name, ok: false, reason: 'no probe wallet is recorded, so the main actions were not tried (scripts/setup-probe-wallet.ts records one)' };
  const scale = rent?.scale ?? 1;
  const problems: string[] = [];
  const near: string[] = [];
  const lines: string[] = [];
  for (const reading of readings) {
    const label = `${reading.flow} on ${reading.where}`;
    if (reading.fee === undefined) {
      problems.push(`${label} does not simulate: ${reading.error ?? 'no reason given'}`);
      continue;
    }
    const cap = capFor({ flow: reading.ceiling }, undefined, scale);
    const worst = Math.round(reading.fee * (reading.newWalletExtra ? NEW_WALLET_FACTOR : 1));
    const text = reading.newWalletExtra ? `${lumens(reading.fee)} lumens, up to ${lumens(worst)} for a new wallet, of ${lumens(cap)} allowed` : `${lumens(reading.fee)} lumens of ${lumens(cap)} allowed`;
    lines.push(`${label}: ${text}`);
    if (worst > cap) problems.push(`${label} would be refused: ${text}`);
    else if (worst > cap * WARN_SHARE) near.push(`${label} is within 20 percent of its ceiling: ${text}`);
  }
  let storage = '';
  if (rent !== undefined) {
    const share = Math.round(rent.percentOfTarget * 10) / 10;
    storage = `storage price ${Math.round(rent.perKb).toLocaleString('en-US')} stroops per kilobyte (${againstReference(rent.perKb)}), network state ${share} percent of its target`;
    if (rent.percentOfTarget >= RENT_FAIL_PERCENT) problems.push(`the network is over its storage target (${share} percent): storing data now costs many times more, and arming is refused above the hard limit`);
    else if (rent.percentOfTarget >= RENT_WARN_PERCENT) near.push(`the network's state is ${share} percent of its storage target; above 100 percent the price of storing data rises steeply`);
  } else {
    near.push('the network storage price could not be read, so the ceilings were held to their base values');
  }
  if (problems.length > 0) return { name, ok: false, reason: [...problems, ...lines].join('; ') };
  const reason = [...lines, storage].filter((part) => part !== '').join('; ');
  if (near.length > 0) return { name, ok: true, warn: true, reason: `${near.join('; ')}; ${reason}` };
  return { name, ok: true, reason };
}

/** The measured costs the ceilings were set from (Dec 17, at 5,741 stroops per kilobyte): see `test/costs.test.ts`, which pins them. */
export const MEASURED_FEES = {
  /** Resource fee of a supply and arm for a brand new wallet (tx cecd5b87, ledger 6301606), with the inclusion bid: the dearest measured. */
  armingNewWallet: 14_092_940 + PROBE_INCLUSION_BID,
  /** The same call simulated for a wallet that had already been used once, an hour later. */
  armingWarmWallet: 10_608_830 + PROBE_INCLUSION_BID,
  /** The Dec 11 arming at 2,638 stroops per kilobyte (tx 47c2f5ee): resource fee. */
  armingDec11: 4_443_423,
} as const;

