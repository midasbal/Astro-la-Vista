// The practice price follower in the bot service: the practice market follows the real XLM price in small steps (the rules and the arithmetic are in
// packages/chain/src/follower.ts). It trades only with the trader account, on our own practice market, with the trader's key from
// PRACTICE_TRADER_SECRET. Without the key (or with the wrong one) the service says so once and the loop is off; everything else runs as before.
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { FOLLOWER_LIMITS, addr, bool, decideStep, followerTargetOf, i128, readFollowerFacts, readFollowerUse, scaledCap, stepLine } from '@astro/chain';
import type { Chain, FollowerFacts, FollowerTarget, FollowerUse, StackConfig } from '@astro/chain';
import { reasonOf } from './log.ts';

export type FollowerTick = 'quiet' | 'waiting' | 'stepped' | 'failed';

export interface FollowerDeps {
  chain: Chain;
  key: Keypair;
  target: FollowerTarget;
  /** One plain line (the service logs it as a `practice` event). */
  say: (reason: string, extra?: { ledger?: number; hash?: string; fee?: number }) => void;
  now?: () => number;
  /** The readers, replaceable for a test. */
  readFacts?: (nowSeconds: number) => Promise<FollowerFacts>;
  readUse?: () => Promise<FollowerUse>;
}

/** One look at the chain and at most one step. Never throws. Says a reason for waiting once (not on every look). */
export function makeFollower(deps: FollowerDeps): { tick: () => Promise<FollowerTick> } {
  // a wait is said once while it lasts: two looks that differ only in their numbers ("3 ledgers ago", "4 ledgers ago") are the same wait
  let lastNote: string | undefined;
  const note = (reason: string): void => {
    const kind = reason.replace(/\d+(\.\d+)?/g, '#');
    if (kind !== lastNote) deps.say(reason);
    lastNote = kind;
  };
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  return {
    async tick() {
      try {
        const facts = await (deps.readFacts ?? ((at: number) => readFollowerFacts(deps.chain, deps.target, at)))(now());
        let decision = decideStep(facts);
        if (decision.act) decision = decideStep(facts, await (deps.readUse ?? (() => readFollowerUse(deps.chain, deps.target)))());
        if (!decision.act) {
          if (decision.level === 'quiet') {
            lastNote = undefined;
            return 'quiet';
          }
          note(`practice follower: ${decision.level === 'waiting' ? 'waiting, ' : 'not stepping, '}${decision.why}`);
          return 'waiting';
        }
        // the visitor's move is read once more just before the send, so a jump that landed after the first read is not traded into
        const held = await deps.chain.read<bigint>(deps.target.prac, 'balance', [addr(deps.target.jumper)]);
        if (BigInt(held) > 0n) {
          note('practice follower: waiting, a visitor has moved the price; waiting until it is put back');
          return 'waiting';
        }
        const { plan } = decision;
        const done = await deps.chain.invoke(deps.key, deps.target.market, 'swap', [addr(deps.key.publicKey()), bool(plan.sellQuote), i128(plan.amount)], {
          label: 'practice follower step',
          quiet: true,
          maxFee: await scaledCap(deps.chain, FOLLOWER_LIMITS.maxFee),
          retryOnChainFailure: false,
        });
        lastNote = undefined;
        deps.say(stepLine(plan, facts.reference?.price ?? plan.to), { ledger: done.ledger, hash: done.hash, fee: Number(done.feeCharged) });
        return 'stepped';
      } catch (error) {
        note(`practice follower: could not look or step: ${reasonOf(error)}`);
        return 'failed';
      }
    },
  };
}

/** The trader's key from the environment, only if it is the account the deployment record names. */
export function followerKeyFrom(env: NodeJS.ProcessEnv, expected: string): { key: Keypair } | { problem: 'missing' | 'wrong' } {
  const text = env['PRACTICE_TRADER_SECRET']?.trim();
  if (!text) return { problem: 'missing' };
  if (!StrKey.isValidEd25519SecretSeed(text)) return { problem: 'wrong' };
  const key = Keypair.fromSecret(text);
  return key.publicKey() === expected ? { key } : { problem: 'wrong' };
}

/**
 * The follower for a service, from the generated app config and the environment. `undefined` when the site has no practice market and trader at all
 * (nothing to follow, nothing said). When it has them but the key is missing or wrong, `warn` is called once with a plain sentence and the service goes
 * on without the loop.
 */
export function followerFor(
  app: { stacks: readonly StackConfig[]; practiceControls?: { trader?: string; jumper?: string } },
  chain: Chain,
  env: NodeJS.ProcessEnv,
  say: FollowerDeps['say'],
  warn: (reason: string) => void,
): { tick: () => Promise<FollowerTick> } | undefined {
  const one = app.stacks.find((s) => s.id === 'stack1');
  const target = one !== undefined ? followerTargetOf(one, app.practiceControls) : undefined;
  if (target === undefined) return undefined;
  const found = followerKeyFrom(env, target.trader);
  if ('problem' in found) {
    warn(
      found.problem === 'missing'
        ? 'PRACTICE_TRADER_SECRET is not set, so this service will not make the practice price follow the real XLM price; everything else runs as usual'
        : 'PRACTICE_TRADER_SECRET is not the key of the practice trader account, so the practice price follower is off; everything else runs as usual',
    );
    return undefined;
  }
  return makeFollower({ chain, key: found.key, target, say });
}

