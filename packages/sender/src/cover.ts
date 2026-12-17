// The stuck-queue guard: the second cover (cover2, see packages/chain/src/cover.ts) may queue its own backstop shares for a visitor's
// "pull the cover", and a queue must never stand for long, because it holds alarm 2 on the default run of Stack 2 and stops judges from
// arming there. A visitor may put the cover back from M ledgers after the pull. If nobody has by H ledgers, this loop does it, signed by
// cover2's own key (COVER2_SECRET in the service's environment). The keeper runs the same check once an hour as a second line.
//
// The loop only ever dequeues cover2's own queue in our own pool, with the same fixed call the route signs (`coverCall`).
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { COVER_LIMITS, PRACTICE_LIMITS, coverCall, coverTargetOf, ledgersText, readCoverFacts, scaledCap, standingFor } from '@astro/chain';
import type { Chain, CoverTarget, StackConfig } from '@astro/chain';
import { reasonOf } from './log.ts';

export type CoverTick = 'quiet' | 'waiting' | 'put-back' | 'failed';

export interface CoverGuardDeps {
  chain: Chain;
  key: Keypair;
  target: CoverTarget;
  /** One plain line (the service logs it as a `cover` event, the keeper prints it). */
  say: (reason: string, extra?: { ledger?: number; hash?: string; ms?: number }) => void;
}

/** One look at the chain: nothing standing is `quiet`, a young queue is `waiting`, an old one is dequeued. Never throws. */
export function makeCoverGuard(deps: CoverGuardDeps): { tick: () => Promise<CoverTick> } {
  // when the node cannot say since when a queue stands, the guard counts from the first ledger it saw one
  let firstSeen: number | undefined;
  let noted = false;
  return {
    async tick() {
      try {
        const facts = await readCoverFacts(deps.chain, deps.target, { pulls: false });
        if (facts.queued === 0n) {
          firstSeen = undefined;
          noted = false;
          return 'quiet';
        }
        firstSeen ??= facts.latest;
        const stood = standingFor(facts) ?? facts.latest - firstSeen;
        if (stood <= COVER_LIMITS.maxStanding) {
          if (!noted) deps.say(`a queue of the second cover stands (${ledgersText(stood)} so far); it is put back after ${COVER_LIMITS.maxStanding} ledgers if nobody does it`, { ledger: facts.latest });
          noted = true;
          return 'waiting';
        }
        const call = coverCall('replace', deps.target, facts);
        const done = await deps.chain.invoke(deps.key, call.contract, call.fn, call.args, { label: 'put the second cover back', quiet: true, maxFee: await scaledCap(deps.chain, PRACTICE_LIMITS.maxFee), retryOnChainFailure: false });
        deps.say(`put the second cover back: a queue had stood ${ledgersText(stood)} (limit ${COVER_LIMITS.maxStanding})`, { ledger: done.ledger, hash: done.hash });
        firstSeen = undefined;
        noted = false;
        return 'put-back';
      } catch (error) {
        deps.say(`could not check or put back the second cover: ${reasonOf(error)}`);
        return 'failed';
      }
    },
  };
}

/** cover2's key from the environment, only if it is the account the deployment record names. */
export function coverKeyFrom(env: NodeJS.ProcessEnv, expected: string): { key: Keypair } | { problem: 'missing' | 'wrong' } {
  const text = env['COVER2_SECRET']?.trim();
  if (!text) return { problem: 'missing' };
  if (!StrKey.isValidEd25519SecretSeed(text)) return { problem: 'wrong' };
  const key = Keypair.fromSecret(text);
  return key.publicKey() === expected ? { key } : { problem: 'wrong' };
}

/**
 * The guard for a service or the keeper, from the generated app config and the environment. `undefined` when the site has no second
 * cover at all (nothing to guard, nothing said). When it has one but the key is missing or wrong, `warn` is called once with a plain
 * sentence and the service goes on without the loop.
 */
export function coverGuardFor(
  app: { stacks: readonly StackConfig[]; practiceControls?: { cover2?: string } },
  chain: Chain,
  env: NodeJS.ProcessEnv,
  say: CoverGuardDeps['say'],
  warn: (reason: string) => void,
): { tick: () => Promise<CoverTick> } | undefined {
  const cover2 = app.practiceControls?.cover2;
  const two = app.stacks.find((s) => s.id === 'stack2');
  const target = cover2 !== undefined && two !== undefined ? coverTargetOf(two, cover2) : undefined;
  if (cover2 === undefined || target === undefined) return undefined;
  const found = coverKeyFrom(env, cover2);
  if ('problem' in found) {
    warn(found.problem === 'missing' ? 'COVER2_SECRET is not set, so this service will not put the second cover back by itself; everything else runs as usual' : 'COVER2_SECRET is not the key of the second cover account, so this service will not put the cover back by itself; everything else runs as usual');
    return undefined;
  }
  return makeCoverGuard({ chain, key: found.key, target, say });
}
