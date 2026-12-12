// Sets up the second cover provider ("cover2", Round 4.7): an ordinary testnet account with no authority over anything. It holds backstop
// shares in the default run of Stack 2 (run 4) and can queue and dequeue its own shares, which sets off and clears alarm 2 for the wallets
// armed there (see packages/chain/src/cover.ts and notes/43). Rerunnable: every step looks at what exists first.
//
// What it does, in order:
//   1. the account: a key in <secrets>/cover2.secret (mode 600, never printed), funded by friendbot once (our own new account), its public key
//      recorded in deployments/testnet.json (practiceControls.cover2)
//   2. trustlines for the practice tokens PBLND and PUSDC (issued by our operator), which a classic account needs to hold them
//   3. LP tokens of our own Comet pool: our operator mints cover2 the practice BLND and USDC it needs, cover2 joins the pool
//   4. the deposit into the backstop of run 4, sized from the chain (below), and a before-and-after look at every wallet armed on run 4
//
// Sizing: after the deposit cover2 must hold at least half of all backstop shares of the pool. A pull queues 40 percent of ALL shares
// (COVER_LIMITS.pullPct), so cover2 can always do it and keeps 10 points of the total, and 40 is 10 points above the policy's limit of 30.
// Dequeueing all of it brings the queued share back to 0. The numbers are printed.
//
// Only our own accounts and contracts are written. Blend's faucet is never used. The only account made is cover2 (friendbot).
// Usage: SECRETS_DIR=/root/astro-secrets node scripts/setup-cover2.ts [--dry-run]
import { COVER_LIMITS, pullAmount } from '@astro/chain';
import { scanArmed } from '@astro/sender';
import { loadAccounts } from './lib/accounts.ts';
import { backstopShares, tokenBalance } from './lib/blend.ts';
import { Chain, addr, i128, u32, vec } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';
import { ensureSecretFile, ensureTrust } from './setup-practice-controls.ts';

const UNIT = 10_000_000n;

/** Whole shares and a percent, for the printout. */
const pct = (part: bigint, whole: bigint): string => (whole === 0n ? '0.0' : (Number((part * 10_000n) / whole) / 100).toFixed(1));

/** The deposit that makes cover2 hold at least half of all shares: what the others hold now, less what cover2 already has. Zero when it is already enough. */
export function depositNeeded(totalShares: bigint, cover2Shares: bigint): bigint {
  const others = totalShares - cover2Shares;
  return others > cover2Shares ? others - cover2Shares : 0n;
}

async function main(): Promise<void> {
  const dry = process.argv.includes('--dry-run');
  const network = loadNetwork();
  const chain = new Chain(network);
  if (network.name !== 'testnet') throw new UserError('The second cover is set up on testnet only.');
  const manifest = readManifest(undefined, network.passphrase);
  const stack2 = manifest?.stack2;
  if (!manifest || !stack2 || !manifest.practiceControls) throw new UserError('Stack 2 and the practice accounts must be set up first (setup-stack2, setup-practice-controls).');
  const pool = stack2.pools.find((entry) => entry.run === stack2.run)?.id;
  if (pool === undefined) throw new UserError(`The deployment record has no pool for the default run ${stack2.run}.`);
  const { operator } = await loadAccounts(chain);
  const viewer = operator.publicKey();
  const backstop = stack2.blend.backstop;
  const comet = stack2.blend.comet;
  const pblnd = stack2.tokens['PBLND'] as string;
  const pusdc = stack2.tokens['PUSDC'] as string;

  step('The account (our own, friendbot only)');
  const made = ensureSecretFile(network.secretsDir, 'cover2');
  const key = made.keypair;
  say(`  cover2 ${key.publicKey()} (${made.created ? 'new key made' : 'key read from its file'}; mode 600, not printed)`);
  if (dry) {
    say('Dry run: the rest would fund it, record it, give it trustlines and LP, and deposit into the backstop of run ' + stack2.run + '. Nothing was written to the chain.');
    return;
  }
  if ((await chain.xlmBalance(key.publicKey())) === undefined) await chain.friendbot(key.publicKey());
  say(`  cover2 holds ${((await chain.xlmBalance(key.publicKey())) ?? 0).toFixed(1)} XLM`);

  step('Recording the public key in the deployment record');
  manifest.practiceControls = { ...manifest.practiceControls, cover2: key.publicKey() };
  say(writeManifest(manifest) ? '  deployments/testnet.json updated (public key only)' : '  deployments/testnet.json already has it');

  step('Trustlines for the practice tokens (issued by our operator)');
  await ensureTrust(chain, key, operator, 'PBLND', pblnd);
  await ensureTrust(chain, key, operator, 'PUSDC', pusdc);

  step(`The backstop of run ${stack2.run}, and the deposit`);
  const total = (await chain.view<{ shares: bigint }>(viewer, backstop, 'pool_data', [addr(pool)])).shares;
  const mine = await backstopShares(chain, viewer, backstop, pool, key.publicKey());
  say(`  all shares ${total}, cover2 holds ${mine} (${pct(mine, total)} percent)`);
  const need = depositNeeded(total, mine);
  if (need === 0n) say('  cover2 already holds at least half of all shares: nothing to deposit');
  else {
    // wallets armed on this pool, and their alarms now: a deposit raises the cover and must not turn any of them on
    const alarmsOf = async (): Promise<{ wallet: string; rule: number; alarm: number }[]> => {
      const policy = stack2.exitPolicy?.id;
      if (policy === undefined) return [];
      const scan = await scanArmed(chain as never, policy, 0);
      const out = [];
      for (const w of scan.wallets) {
        const armed = await chain.read<{ pool: string }>(policy, 'armed', [addr(w.account), u32(w.rule)]).catch(() => undefined);
        if (armed?.pool !== pool) continue;
        out.push({ wallet: w.account, rule: w.rule, alarm: Number(await chain.read<number | bigint>(policy, 'alarm', [addr(w.account), u32(w.rule)])) });
      }
      return out;
    };
    const before = await alarmsOf();
    say(`  wallets armed on run ${stack2.run} before the deposit: ${before.length}, alarms: ${JSON.stringify(before.map((w) => w.alarm))}`);

    const supply = await chain.view<bigint>(viewer, comet, 'get_total_supply');
    const held = await tokenBalance(chain, viewer, comet, key.publicKey());
    if (held < need) {
      const lp = need - held;
      const maxBlnd = ((await tokenBalance(chain, viewer, pblnd, comet)) * lp * 2n) / supply + UNIT;
      const maxUsdc = ((await tokenBalance(chain, viewer, pusdc, comet)) * lp * 2n) / supply + UNIT;
      await chain.invoke(operator, pblnd, 'mint', [addr(key.publicKey()), i128(maxBlnd)], { label: `mint ${Number(maxBlnd) / 1e7} PBLND to cover2`, quiet: true });
      await chain.invoke(operator, pusdc, 'mint', [addr(key.publicKey()), i128(maxUsdc)], { label: `mint ${Number(maxUsdc) / 1e7} PUSDC to cover2`, quiet: true });
      const joined = await chain.invoke(key, comet, 'join_pool', [i128(lp), vec([i128(maxBlnd), i128(maxUsdc)]), addr(key.publicKey())], { label: `comet: cover2 joins for ${Number(lp) / 1e7} LP` });
      say(`  cover2 joined the Comet pool for ${Number(lp) / 1e7} LP: tx ${joined.hash}`);
    }
    const deposited = await chain.invoke(key, backstop, 'deposit', [addr(key.publicKey()), addr(pool), i128(need)], { label: `cover2 deposits ${Number(need) / 1e7} LP into the backstop of run ${stack2.run}` });
    say(`  deposit of ${Number(need) / 1e7} LP into the backstop of run ${stack2.run}: tx ${deposited.hash}, ledger ${deposited.ledger}`);
    const after = await alarmsOf();
    say(`  wallets armed on run ${stack2.run} after the deposit: ${after.length}, alarms: ${JSON.stringify(after.map((w) => w.alarm))}`);
    const turnedOn = after.filter((w) => w.alarm !== 0 && before.find((b) => b.wallet === w.wallet && b.rule === w.rule)?.alarm === 0);
    if (turnedOn.length > 0) throw new UserError(`${turnedOn.length} wallet(s) read an alarm after the deposit that were quiet before it. Look at them before going on.`);
  }

  step('The arithmetic of a pull, from the chain');
  const data = await chain.view<{ shares: bigint; q4w_pct: bigint; tokens: bigint }>(viewer, backstop, 'pool_data', [addr(pool)]);
  const mineNow = await backstopShares(chain, viewer, backstop, pool, key.publicKey());
  const queue = pullAmount({ totalShares: data.shares, available: mineNow });
  say(`  all shares ${data.shares}, cover2 ${mineNow} (${pct(mineNow, data.shares)} percent), queued now ${data.q4w_pct} (seven decimals)`);
  say(`  a pull queues ${queue} shares = ${pct(queue, data.shares)} percent of all shares; the policy's limit is ${Number(COVER_LIMITS.queueLimit) / 1e5} percent, so the margin is ${(Number((queue * 10_000n) / data.shares) - Number(COVER_LIMITS.queueLimit) / 1e3) / 100} points`);
  say(`  after a replace the queue is 0 percent (cover2 holds ${pct(mineNow, data.shares)} percent again)`);
  if (queue === 0n || (queue * PCT) / data.shares < COVER_LIMITS.queueLimit + 500_000n) throw new UserError('A pull would not clear the limit with a margin of 5 points. Not ready.');
  say('Done. Next: COVER2_SECRET in the site and the service (notes/43).');
}

const PCT = 10_000_000n;

if (import.meta.main) run(main);
