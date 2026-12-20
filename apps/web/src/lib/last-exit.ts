// The newest exit the exit policy recorded for a wallet, with the transaction it was in, so that the status page can link to it. It asks the same question as the wallet library's
// readLastExit (the policy's own `exit` event for this wallet since it armed, at most two days back) and keeps the transaction hash the event carries. Read only.
import { addr, eventsFrom, exitCauseText } from '@astro/chain';
import { EXIT_LOOKBACK, partsOf } from '@astro/wallet';
import type { PoolRead } from '@astro/wallet';
import { boardText } from './board-text.ts';
import { scValToNative, xdr } from '@stellar/stellar-sdk';

export interface LastExit {
  ledger: number;
  alarm: number;
  /** "Exited at ledger 6312126 under alarm 3: the price feed gave no price." */
  text: string;
  tx: string | undefined;
}

const HASH = /^[0-9a-f]{64}$/;

export async function readLastExitWithTx(env: PoolRead, wallet: string, armedLedger?: number): Promise<LastExit | undefined> {
  const latest = await env.chain.latestLedger();
  const health = await env.chain.server.getHealth();
  const start = Math.max(armedLedger ?? 0, latest - EXIT_LOOKBACK, (health.oldestLedger ?? 1) + 20);
  if (start > latest) return undefined;
  const topics = [[xdr.ScVal.scvSymbol('exit').toXDR('base64'), addr(wallet).toXDR('base64'), '*']];
  const events = await eventsFrom(env.chain, [{ type: 'contract', contractIds: [partsOf(env.stack).policy], topics }], start, latest);
  const last = events[events.length - 1];
  if (last === undefined) return undefined;
  const data = scValToNative(last.value) as unknown;
  const alarm = typeof data === 'object' && data !== null && 'reason' in data ? Number((data as { reason: unknown }).reason) : 0;
  const hash = (last as { txHash?: unknown }).txHash;
  return { ledger: last.ledger, alarm, text: boardText(exitCauseText(last.ledger, alarm)), tx: typeof hash === 'string' && HASH.test(hash) ? hash : undefined };
}
