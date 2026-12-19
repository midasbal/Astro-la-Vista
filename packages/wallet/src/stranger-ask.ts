// "Ask the network as a stranger": the whole exit of a wallet, simulated as if an address that belongs to no one sent it. No key, no signature,
// nothing is sent: it only asks the network what it would do. The answer is one of four plain things: accepted (an alarm is on, so the policy
// lets the exit through, and the call can only move the wallet's funds back into the wallet), refused (and why), nothing to ask, or unknown.
// It uses the wallet library's own exit call (`buildExit`) and the stranger's authorization (`StrangerWallet.authorize`, an empty signer list
// under the exit rule); it never touches the bot's sending path.
import { Operation } from '@stellar/stellar-sdk';
import type { contract } from '@stellar/stellar-sdk';
import { READER_ADDRESS, REQ, SimulationError, buildExit, describeError, describeVerdict, readContextFor, request, stackForPool, verdictOf } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { INCLUSION_BID, SIGNATURE_LEDGERS, holderOf, hostFunction } from './smart-wallet.ts';
import { policyRefusal, partsOf } from './pool.ts';
import type { PoolRead, PoolStatus } from './pool.ts';
import { StrangerWallet } from './stranger.ts';

export interface StrangerAnswer {
  /**
   * `accepted`: the network would take it. `refused`: it would not. `nothing`: there is no exit to ask about. `unknown`: no answer came back.
   * `partial`: the policy said yes but the whole transaction could not be simulated.
   */
  kind: 'accepted' | 'refused' | 'nothing' | 'unknown' | 'partial';
  text: string;
}

/** Every word of the answers, said once. */
export const STRANGER_TEXT = {
  heading: 'Ask the network as a stranger',
  about:
    "This asks the network what would happen if someone with no key sent this wallet's exit: the whole exit transaction is simulated as if it came from an address that belongs to no one, with no key and no signature. Nothing is sent.",
  button: 'Ask the network as a stranger',
  asking: 'Asking the network...',
  botNote: 'The bot usually gets there first: it looks every few seconds, and an armed wallet is exited within a few ledgers of its alarm becoming readable.',
  notArmed: "There is nothing to ask: this wallet has no exit rule on this stack, so no stranger could exit it.",
  noPosition: 'There is nothing to ask: this wallet has nothing supplied that can be taken out right now.',
} as const;

const feeText = (fee: number): string => `${(fee / 1e7).toFixed(4)} lumens`;

/** The answer when the policy accepted and the whole transaction simulated. */
export const acceptedAnswer = (fee: number): StrangerAnswer => ({
  kind: 'accepted',
  text: `Accepted. Sent from an address that belongs to no one, with no key and no signature, this exit passes the policy's check: an alarm is on, and the exit can only move this wallet's funds back into the wallet itself. Nothing was sent. If someone sent it, it would cost about ${feeText(fee)} in fees, paid by the sender, not by the wallet.`,
});

/** The answer when it would be refused. `reason` is the plain sentence for why. */
export const refusedAnswer = (reason: string): StrangerAnswer => ({
  kind: 'refused',
  text: `Refused. ${reason.endsWith('.') ? reason : `${reason}.`} Nothing was sent. Anyone who tried now would get the same answer, the bot included.`,
});

/** The answer when nothing came back from the network. */
export const noAnswer = (reason: string): StrangerAnswer => ({ kind: 'unknown', text: `No answer from the network: ${reason}. Nothing was sent. Try again in a moment.` });

export interface AskDeps {
  /** The policy's verdict for this exit: 0 accepts. */
  verdict(): Promise<number>;
  /** The whole exit simulated from an address that belongs to no one: the fee, or a throw. */
  simulate(): Promise<{ fee: number }>;
  /** The plain reason when the thrown error is the policy's refusal. */
  refusalOf(error: unknown): string | undefined;
}

/** The logic of the question, with the network behind `deps`. Never throws: no answer is said as "No answer from the network". */
export async function askAsStranger(deps: AskDeps): Promise<StrangerAnswer> {
  let code: number;
  try {
    code = await deps.verdict();
  } catch (error) {
    return noAnswer(describeError(error));
  }
  if (code !== 0) return refusedAnswer(describeVerdict(code));
  try {
    return acceptedAnswer((await deps.simulate()).fee);
  } catch (error) {
    const policy = deps.refusalOf(error);
    if (policy !== undefined) return refusedAnswer(policy);
    if (error instanceof SimulationError) return refusedAnswer(`The policy accepts, but the network refused the whole transaction in its check: ${error.message}`);
    return { kind: 'partial', text: `Partly answered. The policy accepts this exit, but the network could not simulate the whole transaction: ${describeError(error)}. Nothing was sent.` };
  }
}

/**
 * The whole exit of a wallet, simulated from the all-zero address: the network says which authorizations the call needs, the wallet's own is made
 * (empty signer list, exit rule) and the call is simulated again as the policy enforces it. Resolves with the fee, throws what the network refused with.
 * `amount` is what to ask to withdraw and `rule` the wallet's exit rule. Nothing is signed or sent.
 */
export async function simulateExitAsStranger(env: PoolRead, wallet: string, asset: string, amount: bigint, rule: number, spec: contract.Spec): Promise<{ fee: number }> {
  const { pool } = partsOf(env.stack);
  const stranger = await StrangerWallet.open(env.chain, wallet, spec, { checkCode: false });
  const call = buildExit(wallet, pool, asset, amount);
  const func = hostFunction(call.contract, call.function, call.args);
  const recorded = await env.chain.simulateDirect(Operation.invokeHostFunction({ func, auth: [] }), READER_ADDRESS);
  const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
  const until = (await env.chain.latestLedger()) + SIGNATURE_LEDGERS;
  const auth = await Promise.all(entries.map((entry) => (holderOf(entry) === wallet ? stranger.authorize(entry, rule, until) : entry)));
  const enforced = await env.chain.simulateDirect(Operation.invokeHostFunction({ func, auth }), READER_ADDRESS);
  return { fee: Number(enforced.minResourceFee) + INCLUSION_BID };
}

/** The question for a wallet on a pool, answered by the real network. `spec` is `StrangerWallet.loadSpec(chain)`. */
export async function askNetworkAsStranger(env: PoolRead, wallet: string, status: PoolStatus, spec: contract.Spec): Promise<StrangerAnswer> {
  if (status.armed === undefined) return { kind: 'nothing', text: STRANGER_TEXT.notArmed };
  const amount = status.position?.canWithdraw ?? 0n;
  if (amount <= 0n) return { kind: 'nothing', text: STRANGER_TEXT.noPosition };
  // the wallet's own pool: a wallet on another run of Stack 2 than the default is asked on that run's pool, as the status was read there
  const runPool = status.run === undefined ? undefined : env.stack.runs?.find((r) => r.run === status.run)?.pool;
  const own: PoolRead = runPool === undefined || runPool === env.stack.pool ? env : { ...env, stack: stackForPool(env.stack, runPool) as StackConfig };
  const { pool, policy } = partsOf(own.stack);
  const rule = status.armed.rule;
  const ctx = readContextFor(own.chain, own.stack, own.viewer ?? READER_ADDRESS);
  return askAsStranger({
    verdict: () => verdictOf(ctx, wallet, rule, pool, [request(REQ.withdraw, status.asset, amount)]),
    simulate: () => simulateExitAsStranger(own, wallet, status.asset, amount, rule, spec),
    refusalOf: (error) => policyRefusal(error, policy),
  });
}

/** What an answer was given for: the rule, the alarm and the position at the time. An answer is current only while the status still reads the same. */
export const askKey = (status: PoolStatus): string => `${status.stack}|${status.run ?? ''}|${status.armed?.rule ?? ''}|${status.alarm ?? ''}|${status.position?.value ?? ''}`;

/** An answer with the state it was asked about and the ledger it was asked at. */
export interface AskedAnswer extends StrangerAnswer {
  key: string;
  /** The ledger of the status the question was asked on, when that is known. */
  ledger: number | undefined;
}

/** Whether an answer may be shown as the current one: only while the status still reads the same as when it was asked. Otherwise it is cleared. */
export const answerIsCurrent = (answer: AskedAnswer | undefined, status: PoolStatus): boolean => answer !== undefined && answer.key === askKey(status);
