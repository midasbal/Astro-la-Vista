// The visitor path: can a visitor really do the main actions, and at what price against our fee ceilings?
//
// Every flow is simulated for a probe wallet of ours (nothing is signed or sent) and its fee, worked out the way the site works it out before
// it asks for a tap (the simulation's resource fee plus the 100,000 stroop inclusion bid), is set against the flow's ceiling at the network's
// storage price (`capFor`, `rent.ts`). Notes/46 explains why: the arming fee tripled in six days because the network's rent price rose,
// and nothing we ran noticed until a visitor would have.
import { Operation } from '@stellar/stellar-sdk';
import { FEE_CEILING, SimulationError, capFor } from './chain.ts';
import type { Chain, Flow } from './chain.ts';
import type { Check } from './health.ts';
import { RESCUE_HARD_MAX, againstReference } from './rent.ts';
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

/**
 * The share of the network's storage target from which the check warns: the price then rises quickly, and above 100 it is many times higher. It
 * is only a warning at any share: the network's price is not ours to change, and what we can fail on is a flow that would really be refused.
 */
export const RENT_WARN_PERCENT = 90;
export const RENT_OVER_PERCENT = 100;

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
  /** The simulation failed because the exit policy itself refused with its error 10, `AlarmOn` ("Some alarm is already true, so the wallet cannot be armed"). */
  alarmRefused?: boolean;
}

/** The exit policy's error number for arming while an alarm is on (`Error::AlarmOn` in contracts/exit-policy/src/types.rs; a test holds this equal). */
export const POLICY_ALARM_ON = 10;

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
async function simulateFee(chain: Chain, contract: string, fn: string, args: ReturnType<typeof addr>[], policy?: string): Promise<{ fee: number } | { error: string; alarmRefused?: boolean }> {
  try {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract, function: fn, args }));
    return { fee: Number(sim.minResourceFee) + PROBE_INCLUSION_BID };
  } catch (error) {
    return { error: shortError(error), ...(refusedForAlarm(error, policy) ? { alarmRefused: true } : {}) };
  }
}

/** Whether a failed simulation is the exit policy's own refusal to arm while an alarm is on: the error raised first, by the policy, with code 10. Any other failure is not. */
export function refusedForAlarm(error: unknown, policy: string | undefined): boolean {
  if (policy === undefined || !(error instanceof SimulationError)) return false;
  const first = error.firstError();
  return first !== undefined && first.contract === policy && first.code === POLICY_ALARM_ON;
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
    const arm = await simulateFee(chain, helper, 'supply_and_arm', [addr(target.wallet), addr(stack.pool), addr(asset), i128(target.amount), addr(stack.policy), u32(0)], stack.policy);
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
export function judgeVisitorPath(readings: readonly FlowReading[], rent: RentStatus | undefined, explained: Readonly<Record<string, string>> = {}): Check {
  const name = 'visitor path';
  if (readings.length === 0) return { name, ok: false, reason: 'no probe wallet is recorded, so the main actions were not tried (scripts/setup-probe-wallet.ts records one)' };
  const scale = rent?.scale ?? 1;
  const problems: string[] = [];
  const near: string[] = [];
  const lines: string[] = [];
  const skipped: string[] = [];
  for (const reading of readings) {
    const label = `${reading.flow} on ${reading.where}`;
    // arming is refused on purpose while an alarm is on (error 10). When something known explains an alarm (a visitor moved the practice price, the second cover is pulled,
    // an alarm on our own check wallet) the flow is skipped, with the reason; with nothing to explain it, the refusal is a failure like any other
    if (reading.fee === undefined && reading.alarmRefused === true && explained[reading.where] !== undefined) {
      skipped.push(`${label} skipped: the policy refuses to arm while an alarm is on (error 10), and ${explained[reading.where]}`);
      continue;
    }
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
    if (rent.percentOfTarget >= RENT_OVER_PERCENT) near.push(`the test network is at or over its storage target (${share} percent), so storing data costs many times more for everyone on it (nothing we can change; our limits follow the price and a flow is refused only if it passes them)`);
    else if (rent.percentOfTarget >= RENT_WARN_PERCENT) near.push(`the network's state is ${share} percent of its storage target; above 100 percent the price of storing data rises steeply`);
  } else {
    near.push('the network storage price could not be read, so the ceilings were held to their base values');
  }
  if (problems.length > 0) return { name, ok: false, reason: [...problems, ...lines].join('; ') };
  const reason = [...lines, storage].filter((part) => part !== '').join('; ');
  const notes = [...skipped, ...near];
  if (notes.length > 0) return { name, ok: true, warn: true, reason: `${notes.join('; ')}; ${reason}` };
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


/**
 * What the rescue path and the service's own flows cost, as a function of the network's storage price (`perKb`, stroops per kilobyte): a fixed part
 * (the inclusion bid, the instruction and ledger fees) and a part that is proportional to the price (rent). Fitted to what the chain recorded
 * (notes/47): the first exit of a wallet asked 524,890 stroops at about 2,660 per kilobyte (Dec 11) and the same flow simulates at about 1.2M
 * at 5,820; the later exits of a wallet ask 24,000 whatever the price; the first drip to a wallet, the cover's pull and the follower's first
 * trade are the Dec 17 simulations at 5,810. The rent part is rounded up, so a model fee is never below the real one by more than a few percent.
 */
export const FLOW_COSTS = {
  firstExit: { fixed: 118_000, perKb: 190 },
  laterExit: { fixed: 124_000, perKb: 1 },
  firstDrip: { fixed: 110_000, perKb: 108 },
  coverPull: { fixed: 110_000, perKb: 114 },
  firstTrade: { fixed: 110_000, perKb: 45 },
  observation: { fixed: 112_000, perKb: 0 },
} as const;

export type CostName = keyof typeof FLOW_COSTS;

/** The model fee of a flow at a storage price, in stroops. */
export const feeAt = (name: CostName, perKb: number): number => Math.round(FLOW_COSTS[name].fixed + FLOW_COSTS[name].perKb * Math.max(0, perKb));

/** The storage price, in stroops per kilobyte, at a share of the network's target (the network's current settings: 10,000 at the target, 5,000 times the slope above it). */
export function perKbAtPercent(percent: number, settings: { low: number; high: number; growth: number } = { low: -17_000, high: 10_000, growth: 5_000 }): number {
  const share = percent / 100;
  if (share <= 1) return Math.max(1_000, settings.low + (settings.high - settings.low) * share);
  return settings.high + (settings.high - settings.low) * (share - 1) * settings.growth;
}

/** The three shares of the target the rescue path is held to (notes/47). */
export const TARGET_POINTS = [100, 100.1, 101] as const;

export interface RescueFacts {
  /** The network's storage price, or undefined when it could not be read. */
  rent: RentStatus | undefined;
  /** The paying accounts' balances in lumens, when they are known (the manifest lists them); otherwise undefined. */
  payers?: { balancesXlm: readonly number[]; floorXlm: number };
  /** The bot's budget as set: stroops an hour and a day. */
  budget: { hour: number; day: number };
}

/** The exits the bot's paying accounts can pay for at a storage price: each account's balance above the floor, divided by the fee of a first exit. */
export function exitsAffordable(balancesXlm: readonly number[], floorXlm: number, perExitStroops: number): number {
  return balancesXlm.reduce((sum, xlm) => sum + Math.max(0, Math.floor(((xlm - floorXlm) * 1e7) / Math.max(1, perExitStroops))), 0);
}

/** The exits the budget allows in an hour at a storage price (its limit follows the price, so this does not fall as the price rises). The estimate is twice the fee. */
export function exitsPerHour(budgetHour: number, scale: number, perExitStroops: number, cap: number): number {
  const estimate = Math.min(cap, perExitStroops * 2);
  return Math.floor((budgetHour * Math.min(1000, Math.max(1, scale))) / Math.max(1, estimate));
}

/** One run of the demo can have this many wallets in alarm at once (the 58 wallets of Stack 1's run 5, rounded up). */
export const RESCUE_BURST = 60;

/**
 * The check "rescue path", pure: would the bot's exit be let through at the price now, and could it pay for a burst of exits at the price now and
 * at 101 percent of the target. Fails only when a rescue would really be refused (the model fee is over every ceiling the exit may run under, or no
 * paying account can afford one exit); warns when the balances leave less than a burst, or cannot be judged.
 */
export function judgeRescuePath(facts: RescueFacts): Check {
  const name = 'rescue path';
  const { rent } = facts;
  if (rent === undefined) return { name, ok: true, warn: true, reason: 'the network storage price could not be read, so the rescue path was not judged' };
  const scale = rent.scale;
  const perKb = rent.perKb;
  const fee = feeAt('firstExit', perKb);
  const ordinary = capFor({ flow: 'exit' }, undefined, scale);
  const ticketed = Math.max(ordinary, Math.min(FEE_CEILING.exitAfterVerdict * Math.max(1, scale), RESCUE_HARD_MAX));
  const lines = [`a wallet's first exit costs about ${lumens(fee)} lumens at the price now, its ceiling is ${lumens(ordinary)} (${lumens(ticketed)} with a verdict of 0)`];
  const problems: string[] = [];
  const near: string[] = [];
  if (fee > ticketed) problems.push(`a wallet's first exit would be refused: about ${lumens(fee)} lumens against a ceiling of ${lumens(ticketed)}`);
  else if (fee > ordinary) near.push(`a wallet's first exit is over the ordinary ceiling and runs under the verdict-of-0 ceiling (${lumens(ticketed)})`);
  else if (fee > ordinary * WARN_SHARE) near.push(`a wallet's first exit is within 20 percent of its ceiling (${lumens(fee)} of ${lumens(ordinary)})`);
  const perHour = exitsPerHour(facts.budget.hour, scale, fee, ordinary);
  lines.push(`the hourly budget allows about ${perHour} exits at this price`);
  if (perHour < 10) problems.push(`the bot's hourly budget would stop rescues after ${perHour} exits at this price`);
  const worst = feeAt('firstExit', perKbAtPercent(101));
  if (facts.payers === undefined) {
    near.push("the bot's paying accounts are not listed in deployments/testnet.json (practice.botSources), so their balances were not judged");
  } else {
    const { balancesXlm, floorXlm } = facts.payers;
    const now = exitsAffordable(balancesXlm, floorXlm, fee);
    const atTarget = exitsAffordable(balancesXlm, floorXlm, worst);
    lines.push(`${balancesXlm.length} paying accounts hold ${Math.round(balancesXlm.reduce((a, b) => a + b, 0)).toLocaleString('en-US')} lumens: ${now} first exits at this price, ${atTarget} at 101 percent of the target`);
    if (now < 1) problems.push('no paying account can afford one exit at this price');
    else if (now < RESCUE_BURST) near.push(`the paying accounts can pay for ${now} first exits at this price, fewer than a burst of ${RESCUE_BURST}`);
    else if (atTarget < RESCUE_BURST) near.push(`the paying accounts can pay for ${atTarget} first exits at 101 percent of the target, fewer than a burst of ${RESCUE_BURST} (scripts/topup-bot-sources.ts shows what to send)`);
  }
  if (problems.length > 0) return { name, ok: false, reason: [...problems, ...lines].join('; ') };
  if (near.length > 0) return { name, ok: true, warn: true, reason: [...near, ...lines].join('; ') };
  return { name, ok: true, reason: lines.join('; ') };
}

/** What explains an alarm that makes arming refuse, from what the chain says, or undefined when nothing known does (then a refusal to arm is a real failure). Pure. */
export function explainAlarm(facts: { priceMoved: boolean; coverPulled: boolean; checkAlarm: number | undefined }): string | undefined {
  const parts: string[] = [];
  if (facts.priceMoved) parts.push('a visitor has moved the practice price');
  if (facts.coverPulled) parts.push('a visitor has pulled the second cover');
  if (facts.checkAlarm !== undefined && facts.checkAlarm !== 0) parts.push(`alarm ${facts.checkAlarm} is on for our own check wallet on this pool`);
  return parts.length === 0 ? undefined : `${parts.join(' and ')}, which puts every wallet armed there in alarm; the check tries again at its next run`;
}
