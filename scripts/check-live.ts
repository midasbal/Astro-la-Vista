// A read-only check of the public chain that says whether the exit bot and the keeper are doing their jobs. It needs no key and no
// secret, writes nothing, and asks nobody but the public RPC node. It exits non-zero when any check fails, and also when it could not
// read what a check needs: it never reports OK on something it could not see. GitHub Actions runs it every 15 minutes
// (.github/workflows/live-check.yml); a failed run is the alert.
//
// The checks (thresholds are the constants in LIMITS):
//   1. bot alive      the observer's record of one reserve of the practice pool, which the bot writes every 5 minutes (anyone can, so it is a
//                     sign of life, and check 5 is the proof that it acts), is at most 120 ledgers old (about 10 minutes)
//   2. keeper         every reserve of every pool we watch has been observed in the last 1,200 ledgers (about 100 minutes)
//   3. practice market the practice market is not stuck away from the reference price (a jump that was never put back)
//   4. entries        every entry our stacks depend on is there and has at least 30 days left
//   5. rescues        no armed wallet with something to take out has stayed in alarm 3 or 4 for 90 seconds (the bot would have exited it)
// Usage: node scripts/check-live.ts      Environment: STELLAR_RPC_URL (default the public testnet node)
import { Asset, Networks } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { KNOWN, READER_ADDRESS, addr, positionOf, readContextFor, sym, u32, vec } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { DirectChain, livenessAsset, mapLimit, scanArmed, withRetry } from '@astro/sender';
import type { WalletRef } from '@astro/sender';

import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';
import { collect, daysLeft, readTtls, stackViews } from './ttl-keeper.ts';
import type { StackView } from './ttl-keeper.ts';

/** The thresholds. Changing one is a decision, so they are here and nowhere else. */
export const LIMITS = {
  /** The bot's own observation is every 5 minutes (60 ledgers); twice that is the most a live bot can show. */
  livenessLedgers: 120,
  /** The keeper observes a reserve again after 600 ledgers and runs hourly (720 ledgers); this allows one missed run. */
  keeperLedgers: 1200,
  /** The practice market is stuck when this many consecutive rounds are all this far from the reference price. */
  marketRounds: 16,
  marketPercent: 10,
  minDays: 30,
  /** A wallet in alarm 3 or 4 with something to take out gets this long before it counts as not rescued. */
  graceSeconds: 90,
} as const;

export interface Check {
  name: string;
  ok: boolean;
  reason: string;
}

const pass = (name: string, reason: string): Check => ({ name, ok: true, reason });
const fail = (name: string, reason: string): Check => ({ name, ok: false, reason });

/** Check 1, pure. `ledger` is the observer record's ledger, or undefined when there is none. */
export function judgeLiveness(latest: number, ledger: number | undefined, max: number = LIMITS.livenessLedgers): Check {
  const name = 'bot alive';
  if (ledger === undefined) return fail(name, 'the observer has no record of the practice reserve: the bot has never observed it');
  const age = latest - ledger;
  if (!Number.isFinite(age) || age > max) return fail(name, `the bot's last observation of the practice reserve is ${age} ledgers old (more than ${max}): the bot is not running`);
  return pass(name, `the last observation of the practice reserve is ${Math.max(0, age)} ledgers old (limit ${max})`);
}

/** Check 2, pure. */
export function judgeKeeper(latest: number, readings: { label: string; ledger: number | undefined }[], max: number = LIMITS.keeperLedgers): Check {
  const name = 'keeper';
  if (readings.length === 0) return fail(name, 'no reserve to look at');
  const never = readings.filter((r) => r.ledger === undefined);
  if (never.length > 0) return fail(name, `${never.length} reserve(s) were never observed (${never.slice(0, 3).map((r) => r.label).join(', ')})`);
  const old = readings.filter((r) => latest - (r.ledger as number) > max);
  if (old.length > 0) return fail(name, `${old.length} of ${readings.length} reserves were last observed more than ${max} ledgers ago (${old.slice(0, 3).map((r) => `${r.label} ${latest - (r.ledger as number)}`).join(', ')}): the keeper is not running`);
  const oldest = Math.max(...readings.map((r) => latest - (r.ledger as number)));
  return pass(name, `all ${readings.length} reserves observed within ${oldest} ledgers (limit ${max})`);
}

/** Percent apart of two prices, of the second. */
const percentApart = (a: bigint, b: bigint): number => Number(((a > b ? a - b : b - a) * 10_000n) / b) / 100;

/** Check 3, pure. `prices` are the latest rounds, newest first. */
export function judgeMarket(prices: bigint[], reference: bigint, rounds: number = LIMITS.marketRounds, percent: number = LIMITS.marketPercent): Check {
  const name = 'practice market';
  if (reference <= 0n) return fail(name, 'the reference price could not be read');
  if (prices.length < rounds) return fail(name, `only ${prices.length} rounds of prices could be read, ${rounds} are needed to judge`);
  const apart = prices.slice(0, rounds).map((price) => percentApart(price, reference));
  if (apart.every((p) => p > percent)) return fail(name, `the last ${rounds} rounds are all more than ${percent}% from the reference price (now ${apart[0]}%): a jump was not put back`);
  return pass(name, `the latest round is ${apart[0]}% from the reference price (stuck means more than ${percent}% for ${rounds} rounds)`);
}

/** A wallet that was disarmed (or whose armed record was removed) leaves no record, so a missing one says nothing about our health. Every other entry must exist. */
const isArmedRecord = (label: string): boolean => / armed record of /.test(label);

/** Check 4, pure. `days` is undefined for an entry that was not found. An armed record that is not there is a disarmed wallet; one that is there must have its days. */
export function judgeDays(readings: { label: string; days: number | undefined }[], min: number = LIMITS.minDays): Check {
  const name = 'entries';
  const listed = readings.length;
  readings = readings.filter((r) => r.days !== undefined || !isArmedRecord(r.label));
  if (listed === 0) return fail(name, 'no entry was listed');
  const missing = readings.filter((r) => r.days === undefined);
  if (missing.length > 0) return fail(name, `${missing.length} entries are missing or archived (${missing.slice(0, 3).map((r) => r.label).join('; ')})`);
  const low = readings.filter((r) => (r.days as number) < min);
  if (low.length > 0) return fail(name, `${low.length} entries have fewer than ${min} days left (${low.slice(0, 3).map((r) => `${r.label}: ${(r.days as number).toFixed(1)}`).join('; ')})`);
  const shortest = Math.min(...readings.map((r) => r.days as number));
  return pass(name, `${readings.length} entries, the shortest has ${shortest.toFixed(1)} days left (minimum ${min})`);
}

/** Check 5, pure: the wallets that were in alarm with something to take out at both looks, and how many could not be read at all. A wallet that cannot be read is a failure, never a pass. */
export function judgeRescues(still: string[], looked: number, unreadable = 0, expected = 1): Check {
  const name = 'rescues';
  if (unreadable > 0) return fail(name, `${unreadable} armed wallet(s) could not be read from the chain, so nobody can say whether the bot rescued them`);
  if (looked < expected) return fail(name, `only ${looked} armed wallet(s) could be looked at (at least ${expected} are known): the list of armed wallets is incomplete`);
  if (still.length > 0) return fail(name, `${still.length} wallet(s) are still in alarm 3 or 4 with a position ${LIMITS.graceSeconds} seconds after being seen so (${still.slice(0, 3).map((w) => w.slice(0, 8)).join(', ')}): the bot did not rescue them`);
  return pass(name, `${looked} armed wallets looked at, none in alarm 3 or 4 with something to take out`);
}

const otherAsset = (symbol: string): xdr.ScVal => vec([sym('Other'), sym(symbol)]);
const stellarAsset = (id: string): xdr.ScVal => vec([sym('Stellar'), addr(id)]);

interface Context {
  chain: DirectChain;
  manifest: NonNullable<ReturnType<typeof readManifest>>;
  stacks: StackConfig[];
  views: StackView[];
  latest: number;
}

const stackOf = (ctx: Context, view: StackView): StackConfig | undefined => ctx.stacks.find((s) => s.id === view.stateName);

async function checkLiveness(ctx: Context): Promise<Check> {
  const view = ctx.views.find((v) => v.stateName === 'stack1');
  const stack = view ? stackOf(ctx, view) : undefined;
  const asset = stack ? livenessAsset(stack) : undefined;
  if (!view || !asset) return fail('bot alive', 'Stack 1 has no XLM reserve recorded');
  const reading = await ctx.chain.read<{ ledger: number } | null>(view.observer, 'reading', [addr(view.pool), addr(asset)]);
  return judgeLiveness(ctx.latest, reading?.ledger);
}

async function checkKeeper(ctx: Context): Promise<Check> {
  const readings: { label: string; ledger: number | undefined }[] = [];
  for (const view of ctx.views) {
    const found = await mapLimit(view.reserves, 8, async (asset) => ({ label: `${view.stateName} ${asset.slice(0, 6)}`, ledger: (await ctx.chain.read<{ ledger: number } | null>(view.observer, 'reading', [addr(view.pool), addr(asset)]))?.ledger }));
    readings.push(...found);
  }
  return judgeKeeper(ctx.latest, readings);
}

async function checkMarket(ctx: Context): Promise<Check> {
  const market = ctx.manifest.contracts.practiceMarket?.id;
  if (!market) return fail('practice market', 'the manifest has no practice market');
  const reference = await ctx.chain.read<{ price: bigint } | null>(KNOWN.reflectorDexFeed, 'lastprice', [stellarAsset(Asset.native().contractId(Networks.TESTNET))]);
  const prices = await ctx.chain.read<{ price: bigint }[] | null>(market, 'prices', [otherAsset('PRAC'), u32(LIMITS.marketRounds - 1)]);
  if (!reference || !prices) return fail('practice market', 'the market or the reference feed returned no price');
  return judgeMarket(prices.map((p) => BigInt(p.price)), BigInt(reference.price));
}

async function armedWallets(ctx: Context): Promise<Map<string, WalletRef[]>> {
  const found = new Map<string, WalletRef[]>();
  for (const stack of ctx.stacks) {
    if (stack.policy === undefined) continue;
    const scan = await withRetry(() => scanArmed(ctx.chain, stack.policy as string, 0));
    found.set(stack.id, scan.wallets);
  }
  return found;
}

async function checkDays(ctx: Context, wallets: Map<string, WalletRef[]>): Promise<Check> {
  const viewer = READER_ADDRESS;
  const refs = (id: string) => (wallets.get(id) ?? []).map((w) => ({ account: w.account, rule: w.rule }));
  const items = await collect(ctx.chain as never, ctx.manifest, viewer, refs('stack1'), { stack1: refs('stack1'), stack2: refs('stack2') });
  const readings = await readTtls(ctx.chain as never, items);
  return judgeDays(readings.map((r) => ({ label: r.label, days: r.liveUntil === undefined ? undefined : daysLeft(r.liveUntil, ctx.latest) })));
}

const NOT_INSTALLED = 4;

/** Wallets that are in alarm 3 or 4 and hold something that can leave. A wallet the policy says is not armed is skipped; any other failed read is counted as unreadable. */
async function inTrouble(ctx: Context, wallets: Map<string, WalletRef[]>, only?: Set<string>): Promise<{ trouble: string[]; looked: number; unreadable: number }> {
  const trouble: string[] = [];
  let looked = 0;
  let unreadable = 0;
  for (const stack of ctx.stacks) {
    if (stack.policy === undefined || stack.pool === undefined) continue;
    const refs = (wallets.get(stack.id) ?? []).filter((w) => only === undefined || only.has(`${w.account}:${w.rule}`));
    const read = readContextFor(ctx.chain as never, stack, READER_ADDRESS);
    await mapLimit(refs, 8, async (ref) => {
      try {
        const armed = await withRetry(() => ctx.chain.read<{ pool: string; guarded: string[] }>(stack.policy as string, 'armed', [addr(ref.account), u32(ref.rule)])).catch((error: unknown) => {
          if ((error as { codes?: number[] }).codes?.includes(NOT_INSTALLED)) return undefined;
          throw error;
        });
        if (armed === undefined) return;
        looked += 1;
        const alarm = Number(await withRetry(() => ctx.chain.read<number | bigint>(stack.policy as string, 'alarm', [addr(ref.account), u32(ref.rule)])));
        if (alarm !== 3 && alarm !== 4) return;
        for (const asset of armed.guarded) {
          const held = await withRetry(() => positionOf(read, armed.pool, ref.account, asset));
          if (held.value > 0n && held.stats.withdrawable > 2n) {
            trouble.push(`${ref.account}:${ref.rule}`);
            return;
          }
        }
      } catch {
        unreadable += 1;
      }
    });
  }
  return { trouble, looked, unreadable };
}

async function checkRescues(ctx: Context, wallets: Map<string, WalletRef[]>): Promise<Check> {
  // the practice stack's own check wallet is armed and must be found, or the list of armed wallets is not complete
  const expected = ctx.views.filter((v) => v.checkWallet !== undefined).length;
  const first = await inTrouble(ctx, wallets);
  if (first.unreadable > 0 || first.trouble.length === 0) return judgeRescues([], first.looked, first.unreadable, expected);
  await new Promise((resolve) => setTimeout(resolve, LIMITS.graceSeconds * 1000));
  const second = await inTrouble(ctx, wallets, new Set(first.trouble));
  return judgeRescues(second.trouble, first.looked, second.unreadable, expected);
}

/** Runs one check; a check that cannot read what it needs fails, it never passes by default. */
async function attempt(name: string, run: () => Promise<Check>): Promise<Check> {
  try {
    return await run();
  } catch (error) {
    const first = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error';
    return fail(name, `could not read the chain: ${first.replace(/S[A-Z2-7]{55}/g, '[removed]').slice(0, 200)}`);
  }
}

export async function runChecks(rpcUrl: string): Promise<Check[]> {
  const chain = new DirectChain({ name: 'testnet', passphrase: Networks.TESTNET, rpcUrl, friendbotUrl: '' });
  const manifest = readManifest(undefined, Networks.TESTNET);
  if (!manifest) return [fail('setup', 'the deployment record deployments/testnet.json is missing')];
  const config = buildAppConfig(manifest, { commit: 'check-live', builtAt: new Date().toISOString() });
  const latest = await withRetry(() => chain.latestLedger()).catch(() => undefined);
  if (latest === undefined) return [fail('setup', 'the RPC node did not answer')];
  const ctx: Context = { chain, manifest, stacks: config.stacks as StackConfig[], views: stackViews(manifest), latest };
  const checks: Check[] = [];
  checks.push(await attempt('bot alive', () => checkLiveness(ctx)));
  checks.push(await attempt('keeper', () => checkKeeper(ctx)));
  checks.push(await attempt('practice market', () => checkMarket(ctx)));
  let wallets: Map<string, WalletRef[]> | undefined;
  try {
    wallets = await armedWallets(ctx);
  } catch (error) {
    const reason = `could not read the armed events: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`;
    checks.push(fail('entries', reason), fail('rescues', reason));
  }
  if (wallets !== undefined) {
    const known = wallets;
    checks.push(await attempt('entries', () => checkDays(ctx, known)));
    checks.push(await attempt('rescues', () => checkRescues(ctx, known)));
  }
  return checks;
}

export const render = (checks: Check[]): string[] => [
  ...checks.map((c) => `${c.ok ? 'OK  ' : 'FAIL'} ${c.name}: ${c.reason}`),
  checks.every((c) => c.ok) ? `check-live: all ${checks.length} checks passed` : `check-live: ${checks.filter((c) => !c.ok).length} of ${checks.length} checks FAILED`,
];

if (import.meta.main) {
  const rpcUrl = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
  runChecks(rpcUrl).then(
    (checks) => {
      for (const line of render(checks)) console.log(line);
      process.exit(checks.every((c) => c.ok) ? 0 : 1);
    },
    (error: unknown) => {
      console.log(`FAIL check-live: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`);
      process.exit(1);
    },
  );
}
