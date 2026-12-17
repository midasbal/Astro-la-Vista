import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLLOWER_LIMITS, afterSwap, decideStep, driftPercent, judgeFollowing, planStep, priceText, spotOf, stepLine } from '../src/follower.ts';
import type { FollowerFacts } from '../src/follower.ts';
import { UNIT } from '../src/format.ts';

const S = 100_000_000_000_000n;
/** The practice market on Dec 17: 0.645 PRAC against 1.55 QUSD, a price of 2.4034. */
const TOKEN = 6_450_418n;
const QUOTE = 15_503_035n;
const REF = 226_188_463_177_168n; // 2.2618846, the Reflector reference of Dec 17

const facts = (over: Partial<FollowerFacts> = {}): FollowerFacts => ({
  latest: 100_000,
  moved: false,
  jumperChange: 50_000,
  traderChange: 90_000,
  token: TOKEN,
  quote: QUOTE,
  closed: spotOf(TOKEN, QUOTE),
  reference: { price: REF, timestamp: 1_000_000 },
  nowSeconds: 1_000_100,
  traderPrac: 3_549_582n,
  traderQusd: 9_994_496_981n,
  ...over,
});

test('the follower\'s window fits what the market answers (21 rounds)', () => {
  assert.ok(FOLLOWER_LIMITS.failRounds <= 21);
});

test('the step limit sits far under the adapter limit: 20 to 1 at the cap, 10 to 1 at the hard ceiling', () => {
  assert.ok(FOLLOWER_LIMITS.adapterLimitPercent / FOLLOWER_LIMITS.stepPercent >= 20);
  assert.ok(FOLLOWER_LIMITS.adapterLimitPercent / FOLLOWER_LIMITS.hardStepPercent >= 10);
  assert.ok(FOLLOWER_LIMITS.minGapLedgers >= 24, 'at least two market rounds (12 ledgers each) between steps');
});

test('planStep: from 6.25 percent apart the first step moves the price down by one percent, by the market\'s own arithmetic', () => {
  const plan = planStep(TOKEN, QUOTE, 226_188_463_177_168n * 1n);
  assert.ok(!('refused' in plan));
  if ('refused' in plan) return;
  assert.equal(plan.sellQuote, false, 'a lower price is reached by selling the practice token');
  assert.ok(plan.movePercent > 0.99 && plan.movePercent <= 1.0001, `${plan.movePercent}`);
  const next = afterSwap(TOKEN, QUOTE, plan.sellQuote, plan.amount);
  assert.equal(spotOf(next.token, next.quote), plan.to, 'the plan reports the price the market would have');
  assert.ok(plan.to < plan.from);
});

test('planStep: never more than the cap, never past the reference, up and down, over many market sizes and gaps (worst rounding included)', () => {
  let worst = 0;
  for (const token of [1_000n, 25_000n, 640_000n, 6_450_418n, 90_000_000n, 4_000_000_000n]) {
    for (const ratio of [0.2, 1, 2.4034, 40]) {
      const quote = BigInt(Math.round(Number(token) * ratio)) || 1n;
      const from = spotOf(token, quote);
      for (const gap of [0.002, 0.004, 0.0099, 0.0101, 0.03, 0.0625, 0.2, 0.45, -0.002, -0.0101, -0.03, -0.0625, -0.2]) {
        const reference = BigInt(Math.round(Number(from) * (1 + gap)));
        const plan = planStep(token, quote, reference);
        if ('refused' in plan) continue;
        worst = Math.max(worst, plan.movePercent);
        assert.ok(plan.movePercent <= FOLLOWER_LIMITS.hardStepPercent, `${token}/${quote} gap ${gap}: ${plan.movePercent}`);
        // by the arithmetic of the market, not by the plan's own word
        const next = afterSwap(token, quote, plan.sellQuote, plan.amount);
        assert.ok(driftPercent(spotOf(next.token, next.quote), from) <= FOLLOWER_LIMITS.hardStepPercent);
        // toward the reference
        if (reference > from) assert.ok(plan.to > plan.from);
        else assert.ok(plan.to < plan.from);
        // when the reference is nearer than one step, the price lands on it (within a stroop-sized rounding of a market this small)
        if (Math.abs(gap) < 0.0099 && token >= 640_000n) assert.ok(driftPercent(plan.to, reference) < 0.01, `${gap}: ${driftPercent(plan.to, reference)}`);
        // and when it is farther, the step is the cap to within rounding
        if (Math.abs(gap) > 0.0105 && token >= 640_000n) assert.ok(Math.abs(plan.movePercent - FOLLOWER_LIMITS.stepPercent) < 0.01, `${gap}: ${plan.movePercent}`);
      }
    }
  }
  assert.ok(worst > 0.5, 'steps were really planned');
  assert.ok(worst <= FOLLOWER_LIMITS.hardStepPercent);
});

test('planStep: a step that would move more than the ceiling is refused, and a market with no price is refused', () => {
  const tight = planStep(TOKEN, QUOTE, 226_188_463_177_168n, { stepPercent: 5, hardStepPercent: 2 });
  assert.ok('refused' in tight);
  assert.ok('refused' in planStep(0n, QUOTE, REF));
  assert.ok('refused' in planStep(TOKEN, QUOTE, 0n));
});

test('decideStep: a step when more than the dead band apart; nothing inside the dead band', () => {
  const far = decideStep(facts());
  assert.equal(far.act, true);
  const near = decideStep(facts({ reference: { price: spotOf(TOKEN, QUOTE) * 10_050n / 10_000n, timestamp: 1_000_000 } }));
  assert.deepEqual([near.act, !near.act && near.level], [false, 'quiet']);
  const edge = decideStep(facts({ reference: { price: (spotOf(TOKEN, QUOTE) * 1_000n) / 1_011n, timestamp: 1_000_000 } }));
  assert.equal(edge.act, true, 'just over one percent apart is stepped');
});

test('decideStep: the step is at most the cap, and the first catch-up from 6.25 percent takes six steps of one percent', () => {
  let token = TOKEN;
  let quote = QUOTE;
  const reference = 226_188_463_177_168n;
  let steps = 0;
  for (; steps < 30; steps += 1) {
    const d = decideStep(facts({ token, quote, closed: spotOf(token, quote) }));
    if (!d.act) break;
    assert.ok(d.plan.movePercent <= FOLLOWER_LIMITS.stepPercent + 0.001);
    const next = afterSwap(token, quote, d.plan.sellQuote, d.plan.amount);
    token = next.token;
    quote = next.quote;
  }
  assert.equal(steps, 6);
  assert.ok(driftPercent(spotOf(token, quote), reference) <= FOLLOWER_LIMITS.deadBandPercent);
});

test('decideStep: no trade while a visitor\'s move stands, and none during the waits after a restore or after its own last step', () => {
  const moved = decideStep(facts({ moved: true }));
  assert.equal(!moved.act && moved.level, 'waiting');
  assert.match(!moved.act ? moved.why : '', /visitor has moved the price/);
  const restored = decideStep(facts({ jumperChange: 100_000 - (FOLLOWER_LIMITS.afterRestoreLedgers - 1) }));
  assert.match(!restored.act ? restored.why : '', /put back/);
  assert.equal(decideStep(facts({ jumperChange: 100_000 - FOLLOWER_LIMITS.afterRestoreLedgers })).act, true);
  const justStepped = decideStep(facts({ traderChange: 100_000 - (FOLLOWER_LIMITS.minGapLedgers - 1) }));
  assert.match(!justStepped.act ? justStepped.why : '', /one step per 24 ledgers/);
  assert.equal(decideStep(facts({ traderChange: 100_000 - FOLLOWER_LIMITS.minGapLedgers })).act, true);
  const pending = decideStep(facts({ closed: spotOf(TOKEN, QUOTE) * 101n / 100n }));
  assert.match(!pending.act ? pending.why : '', /not yet in a closed round/);
});

test('decideStep: a stale or missing reference, a drift above 50 percent, and a trader without enough funds stop the step and say why', () => {
  const stale = decideStep(facts({ nowSeconds: 1_000_000 + FOLLOWER_LIMITS.maxReferenceAgeSeconds + 1 }));
  assert.match(!stale.act ? stale.why : '', /minutes old/);
  assert.match((decideStep(facts({ reference: undefined })) as { why: string }).why, /could not be read/);
  const wild = decideStep(facts({ reference: { price: spotOf(TOKEN, QUOTE) / 3n, timestamp: 1_000_000 } }));
  assert.match(!wild.act ? wild.why : '', /something is wrong with the feed/);
  const poor = decideStep(facts({ traderPrac: 1n }));
  assert.match(!poor.act ? poor.why : '', /needs a top-up from the operator/);
  // the other direction needs the QUSD
  const up = facts({ reference: { price: (spotOf(TOKEN, QUOTE) * 105n) / 100n, timestamp: 1_000_000 }, traderQusd: 1n });
  assert.match((decideStep(up) as { why: string }).why, /QUSD/);
});

test('decideStep: the daily caps on steps and on what is traded', () => {
  assert.equal(decideStep(facts(), { steps: FOLLOWER_LIMITS.stepsPerDay - 1, notional: 0n }).act, true);
  const steps = decideStep(facts(), { steps: FOLLOWER_LIMITS.stepsPerDay, notional: 0n });
  assert.match(!steps.act ? steps.why : '', /daily cap of 60 steps/);
  const spend = decideStep(facts(), { steps: 3, notional: FOLLOWER_LIMITS.notionalPerDay });
  assert.match(!spend.act ? spend.why : '', /daily cap of 10 practice QUSD/);
  assert.ok(FOLLOWER_LIMITS.notionalPerDay === 10n * UNIT);
});

test('the log line of a step: prices, reference and the drift after it', () => {
  const plan = planStep(TOKEN, QUOTE, 226_188_463_177_168n);
  assert.ok(!('refused' in plan));
  if ('refused' in plan) return;
  const line = stepLine(plan, 226_188_463_177_168n);
  assert.match(line, /^practice market: 2\.4034 to 2\.3794, reference 2\.2619, drift now 5\.2 percent$/);
  assert.equal(priceText(S * 2n), '2.0000');
});

test('judgeFollowing: following with a small drift, a warning, stuck while the follower is running, moved by a visitor, and not set up', () => {
  const ref = 226_188_463_177_168n;
  const rounds = (price: bigint, n = 20): bigint[] => Array.from({ length: n }, () => price);
  const near = ref * 1_008n / 1_000n;
  const ok = judgeFollowing({ prices: rounds(near), reference: ref, moved: false, traderAgeLedgers: 500 }, 5);
  assert.deepEqual([ok.following, ok.warn, ok.failed], [true, false, false]);
  assert.match(ok.text, /^following the real price, 0\.8 percent apart$/);
  const warn = judgeFollowing({ prices: [ref * 106n / 100n, ...rounds(near, 19)], reference: ref, moved: false, traderAgeLedgers: 500 }, 5);
  assert.deepEqual([warn.warn, warn.failed], [true, false]);
  const stuck = judgeFollowing({ prices: rounds(ref * 107n / 100n), reference: ref, moved: false, traderAgeLedgers: 500 }, 5);
  assert.equal(stuck.failed, true);
  assert.match(stuck.text, /20 rounds/);
  assert.equal(judgeFollowing({ prices: rounds(ref * 107n / 100n, 10), reference: ref, moved: false, traderAgeLedgers: 500 }, 5).failed, false, 'too few rounds to say it is stuck');
  const moved = judgeFollowing({ prices: rounds(ref * 140n / 100n), reference: ref, moved: true, traderAgeLedgers: 500 }, 5);
  assert.deepEqual([moved.failed, moved.warn], [false, false]);
  assert.match(moved.text, /moved by a visitor/);
  const notSetUp = judgeFollowing({ prices: rounds(ref * 107n / 100n), reference: ref, moved: false, traderAgeLedgers: 6 * 17_280 }, 5);
  assert.deepEqual([notSetUp.following, notSetUp.failed, notSetUp.warn], [false, false, true]);
  assert.match(notSetUp.text, /nothing keeps it near the real price/);
  assert.equal(judgeFollowing({ prices: rounds(ref * 107n / 100n), reference: ref, moved: false, traderAgeLedgers: undefined }, 5).following, false);
});
