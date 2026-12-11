// A stranger's exit, and what the policy's verdict means in words.
import type { xdr } from '@stellar/stellar-sdk';
import { REQ, request, submitArgs } from './blend.ts';
import { verdictText } from './reasons.ts';

/** Stroops kept back from what Blend would pay out, so that rounding never makes the request refused. */
export const EXIT_MARGIN = 2n;

/**
 * How much to ask for: the position, but never more than what can really be withdrawn (Blend refuses a withdrawal that leaves a
 * reserve above its maximum utilization) less a small margin. A partial exit is a normal outcome, not a failure.
 */
export function sizeExit(input: { position: bigint; withdrawable: bigint }): bigint {
  const room = input.withdrawable > EXIT_MARGIN ? input.withdrawable - EXIT_MARGIN : 0n;
  const position = input.position > 0n ? input.position : 0n;
  return position < room ? position : room;
}

/** The amounts to try, largest first: what was asked, then what fits under the maximum with the margin, then smaller fractions of it. */
export function exitCandidates(amount: bigint, withdrawable: bigint): bigint[] {
  return [amount, withdrawable > EXIT_MARGIN ? withdrawable - EXIT_MARGIN : 0n, (withdrawable * 9n) / 10n, (withdrawable * 5n) / 10n].filter((value, index, all) => value > 0n && value <= amount && all.indexOf(value) === index);
}

/** The call a stranger sends for a wallet: a withdrawal from `pool`, as `submit` takes it. */
export function buildExit(wallet: string, pool: string, asset: string, amount: bigint): { contract: string; function: 'submit'; args: xdr.ScVal[] } {
  return { contract: pool, function: 'submit', args: submitArgs(wallet, [request(REQ.withdraw, asset, amount)]) };
}

/** The plain sentence for a verdict number. 0 always says that it is not a promise that the transaction will succeed. */
export const describeVerdict = verdictText;
