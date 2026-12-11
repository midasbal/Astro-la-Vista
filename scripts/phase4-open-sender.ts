// The Node proof of the open sender, on testnet, in the foreground. Six fresh wallets (software passkeys) are armed on Stack 1; then:
//   1. a practice jump with the open sender in DRY RUN: it must show that it would exit every wallet and send nothing;
//   2. a second jump with the open sender running for real (two children, one with one paying account and three wallets, one with two
//      paying accounts and two wallets): every wallet must be exited with the position at 0, the funds in the wallet and the rule still
//      installed, and the ledgers are recorded (first alarm read, exit landed), which also answers whether one paying account lands two exits in one ledger;
//   3. the sixth wallet is exited with the existing stranger-exit code path (the one the demos use) and compared with a wallet the open sender exited.
// Testnet writes: our own wallets, our own practice market, friendbot for this run's own throwaway accounts. The market is restored in a
// finally block. The children are stopped by process id before the script ends. No secret key is printed.
//
// Usage: node scripts/phase4-open-sender.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { Asset, scValToNative } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, UserError, deployerKeypair, positionOf, readContextFor } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { deployWallet, fundWallet, prepareArming, readRule } from '@astro/wallet';
import type { PoolEnv, PoolRead, SmartWallet } from '@astro/wallet';
import { Throwaway } from '@astro/wallet/throwaway';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import { loadAccounts } from './lib/accounts.ts';
import { REQUEST, request, submitArgs, tokenBalance } from './lib/blend.ts';
import { Chain, addr, bool, i128, u32 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const I128_MAX = 2n ** 127n - 1n;
const NAMES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const node = process.execPath;

function expect(condition: boolean, what: string): void {
  if (!condition) throw new UserError(`Check failed: ${what}`);
  say(`  ok: ${what}`);
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Child {
  name: string;
  proc: ChildProcess;
  lines: string[];
  done: Promise<number | null>;
}

function startChild(name: string, args: string[]): Child {
  const proc = spawn(node, ['scripts/open-sender.ts', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines: string[] = [];
  const take = (chunk: Buffer): void => {
    for (const line of chunk.toString().split('\n')) if (line.trim() !== '') lines.push(line);
  };
  proc.stdout.on('data', take);
  proc.stderr.on('data', take);
  const done = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  return { name, proc, lines, done };
}

async function stop(child: Child): Promise<void> {
  if (child.proc.exitCode !== null || child.proc.signalCode !== null) return;
  child.proc.kill('SIGTERM');
  const result = await Promise.race([child.done, pause(15_000).then(() => 'late' as const)]);
  if (result === 'late') {
    child.proc.kill('SIGKILL');
    await child.done;
  }
}

const events = (child: Child): Array<Record<string, string | number>> =>
  child.lines.filter((line) => line.trimStart().startsWith('{')).map((line) => JSON.parse(line.trim()) as Record<string, string | number>);

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest) throw new UserError('There is no deployment manifest.');
  const config = buildAppConfig(manifest, { commit: 'node proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const policy = one.policy as string;
  const pool = one.pool as string;
  const xlmAsset = one.assets['XLM'] as string;
  const market = manifest.contracts.practiceMarket?.id;
  if (!market) throw new UserError('The practice market is not set up.');
  const accounts = await loadAccounts(chain);
  const trader = accounts.trader;
  const xlm = Asset.native().contractId(network.passphrase);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  const env: PoolEnv = { chain, payer, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const read: PoolRead = { chain, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const ctx = readContextFor(chain, one, DEPLOYER_ADDRESS);
  const alarmOf = (account: string, rule: number): Promise<number> => chain.read<number>(policy, 'alarm', [addr(account), u32(rule)]);
  const supplyOf = async (account: string): Promise<bigint> => (await positionOf(ctx, pool, account, xlmAsset)).value;
  const lumens = (account: string): Promise<bigint> => tokenBalance(chain, DEPLOYER_ADDRESS, xlm, account);

  step('Six fresh wallets on Stack 1: create, fund 150 lumens, supply 100 and arm Standard (the same library functions the page calls)');
  const wallets: Record<string, { wallet: SmartWallet; rule: number }> = {};
  for (const name of NAMES) {
    const signer = softSigner(newSoftPasskey());
    const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), signer);
    await fundWallet({ chain, payer, xlm }, made.wallet.address, 150n * UNIT);
    const arm = await prepareArming(env, made.wallet, { symbol: 'XLM', amount: 100n * UNIT, level: 0 });
    const armed = await arm.prepared.confirm();
    const found = await readRule(read, made.wallet.address);
    if (found === undefined) throw new UserError(`Wallet ${name} has no exit rule after arming.`);
    wallets[name] = { wallet: made.wallet, rule: found.rule };
    say(`  ${name}: ${made.wallet.address} rule ${found.rule}, deploy ${made.hash}, arm ${armed.hash} (ledger ${armed.ledger})`);
  }
  for (const name of NAMES) expect((await alarmOf(wallets[name]!.wallet.address, wallets[name]!.rule)) === 0, `${name} reads alarm 0`);
  const addrOf = (name: string): string => wallets[name]!.wallet.address;
  const ruleOf = (name: string): number => wallets[name]!.rule;
  const walletArgs = (names: readonly string[]): string[] => names.flatMap((name) => ['--wallet', `${addrOf(name)}:${ruleOf(name)}`]);

  // ---- helpers around one practice jump
  let displaced: bigint | undefined;
  const jump = async (): Promise<{ hash: string; ledger: number }> => {
    const swapped = await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(true), i128(6n * UNIT)], { label: 'trader buys PRAC with 6 QUSD (the practice jump)' });
    displaced = scValToNative(swapped.returnValue as xdr.ScVal) as bigint;
    say(`  jump tx ${swapped.hash}, ledger ${swapped.ledger}`);
    return { hash: swapped.hash, ledger: swapped.ledger };
  };
  const restore = async (): Promise<void> => {
    if (displaced === undefined) return;
    const back = await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(false), i128(displaced)], { label: 'trader sells the PRAC back (restore)' });
    displaced = undefined;
    say(`  restore tx ${back.hash}, ledger ${back.ledger}`);
  };
  /** Polls every wallet's alarm about once a second; records the ledger at which each first read non-zero. */
  const firstSeen = new Map<string, number>();
  /** What wallet A's alarm read at each ledger the proof looked, to explain the timing afterwards. */
  const trace: string[] = [];
  let lastTrace = '';
  const watchFirst = async (names: readonly string[], seconds: number, until: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      const ledger = await chain.latestLedger();
      await Promise.all(
        names.map(async (name) => {
          if (firstSeen.has(name)) return;
          const value = await alarmOf(addrOf(name), ruleOf(name)).catch(() => -1);
          if (name === 'A' && `${value}` !== lastTrace) {
            lastTrace = `${value}`;
            trace.push(`${ledger}:${value}`);
          }
          if (value > 0) firstSeen.set(name, ledger);
        }),
      );
      if (await until()) return;
      await pause(1000);
    }
    throw new UserError('Timed out waiting.');
  };
  const quiet = async (names: readonly string[]): Promise<void> => {
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      const alarms = await Promise.all(names.map((name) => alarmOf(addrOf(name), ruleOf(name))));
      if (alarms.every((alarm) => alarm === 0)) return;
      await pause(5000);
    }
    throw new UserError('The alarms did not go quiet in 300 s.');
  };

  const children: Child[] = [];
  try {
    // ---- 1. dry run
    step('1. Practice jump, then the open sender in DRY RUN for all six wallets (it must show what it would do and send nothing)');
    const jump1 = await jump();
    await watchFirst(NAMES, 120, async () => NAMES.every((name) => firstSeen.has(name)));
    say(`  first alarm read at ledger ${[...firstSeen].map(([n, l]) => `${n}:${l}`).join(' ')} (jump landed in ledger ${jump1.ledger})`);
    const before = await Promise.all(NAMES.map((name) => supplyOf(addrOf(name))));
    const dry = startChild('dry', ['--stack', '1', ...walletArgs(NAMES), '--dry-run', '--once']);
    const dryCode = await dry.done;
    for (const line of dry.lines.filter((l) => !l.trimStart().startsWith('{'))) say(`  | ${line}`);
    expect(dryCode === 0, 'the dry run exited cleanly');
    const wouldExit = dry.lines.filter((l) => l.includes('WOULD EXIT')).length;
    expect(wouldExit === 6, `the dry run said WOULD EXIT for all six wallets (${wouldExit})`);
    expect(!dry.lines.some((l) => /"event":"(sent|landed)"/.test(l) && !l.includes('dry-run')), 'the dry run sent nothing (its only "sent" is the dry-run marker)');
    const afterDry = await Promise.all(NAMES.map((name) => supplyOf(addrOf(name))));
    expect(before.every((value, i) => value === afterDry[i] || (afterDry[i] as bigint) >= value - 2n), 'every position is where it was after the dry run (a few stroops of interest at most)');
    expect(afterDry.every((value) => value > 99n * UNIT), 'every wallet still holds about 100 lumens in the pool');
    step('Restore the market; wait for the alarms to go quiet');
    await restore();
    await quiet(NAMES);
    say('  all six alarms read 0');
    firstSeen.clear();

    // ---- 2. real run
    step('2. The open sender for real: child 1 has one paying account for A, B, C; child 2 has two paying accounts for D, E (both started before the jump)');
    const c1 = startChild('one-source', ['--stack', '1', ...walletArgs(['A', 'B', 'C']), '--sources', '1']);
    const c2 = startChild('two-sources', ['--stack', '1', ...walletArgs(['D', 'E']), '--sources', '2']);
    children.push(c1, c2);
    for (const child of children) {
      const deadline = Date.now() + 120_000;
      while (!child.lines.some((l) => l.startsWith('Serving')) && Date.now() < deadline) await pause(500);
      if (!child.lines.some((l) => l.startsWith('Serving'))) throw new UserError(`${child.name} did not start: ${child.lines.slice(-3).join(' | ')}`);
      say(`  ${child.name} is up: ${child.lines.find((l) => l.startsWith('Serving'))}`);
    }
    const before2: Record<string, bigint> = {};
    for (const name of NAMES) before2[name] = await lumens(addrOf(name));
    const jump2 = await jump();
    say(`  second jump landed in ledger ${jump2.ledger}`);
    const served = ['A', 'B', 'C', 'D', 'E'] as const;
    const landedBy = (child: Child): Map<string, { hash: string; ledger: number }> => {
      const map = new Map<string, { hash: string; ledger: number }>();
      for (const e of events(child)) if (e.event === 'landed') map.set(String(e.wallet), { hash: String(e.hash), ledger: Number(e.ledger) + Number(e.delta) });
      return map;
    };
    await watchFirst(NAMES, 240, async () => {
      const done = new Map([...landedBy(c1), ...landedBy(c2)]);
      return served.every((name) => done.has(addrOf(name)));
    });
    const landed = new Map([...landedBy(c1), ...landedBy(c2)]);
    const firstRead = new Map<string, number>();
    for (const child of children) for (const e of events(child)) if (e.event === 'alarm' && !firstRead.has(String(e.wallet))) firstRead.set(String(e.wallet), Number(e.ledger));
    say('\n  wallet | first alarm read by the proof | first alarm read by the sender | exit landed in | ledgers from first alarm | tx');
    for (const name of served) {
      const l = landed.get(addrOf(name));
      const seen = firstSeen.get(name) ?? NaN;
      say(`  ${name} | ${seen} | ${firstRead.get(addrOf(name)) ?? 'n/a'} | ${l?.ledger} | ${(l?.ledger ?? NaN) - seen} | ${l?.hash}`);
    }
    for (const name of served) {
      const address = addrOf(name);
      expect((await supplyOf(address)) === 0n, `${name}: the position is 0`);
      const balance = await lumens(address);
      expect(balance - (before2[name] as bigint) >= 99n * UNIT, `${name}: the funds went to the wallet itself (+${Number(balance - (before2[name] as bigint)) / 1e7} lumens, now ${Number(balance) / 1e7})`);
      const rule = await readRule(read, address);
      expect(rule !== undefined && rule.rule === ruleOf(name), `${name}: the exit rule is still installed (rule ${rule?.rule})`);
    }
    const ledgersOne = ['A', 'B', 'C'].map((name) => landed.get(addrOf(name))?.ledger as number);
    const ledgersTwo = ['D', 'E'].map((name) => landed.get(addrOf(name))?.ledger as number);
    say(`\n  alarm of A as the proof read it (ledger:value, changes only): ${trace.join(' ')}`);
    for (const child of children) for (const line of events(child).filter((e) => ['alarm', 'landed', 'sent', 'budget', 'no-source', 'error', 'refused', 'retry'].includes(String(e.event)))) say(`  ${child.name} log: ${JSON.stringify({ event: line.event, wallet: String(line.wallet ?? '').slice(0, 6), alarm: line.alarm, ledger: line.ledger, delta: line.delta, reason: line.reason })}`);
    say(`\n  SOURCE MEASUREMENT: one paying account, three wallets in alarm: landed in ledgers ${ledgersOne.join(', ')}`);
    say(`  SOURCE MEASUREMENT: two paying accounts, two wallets in alarm: landed in ledgers ${ledgersTwo.join(', ')}`);

    // ---- 3. the existing path for F
    step('3. The existing stranger-exit path (SmartWallet.call as the trader, the way the demos exit) for wallet F, to compare with A');
    const f = wallets['F']!;
    const fBefore = await lumens(f.wallet.address);
    const fAlarm = await alarmOf(f.wallet.address, f.rule);
    expect(fAlarm !== 0, `F still reads a non-zero alarm (${fAlarm})`);
    const existing = await f.wallet.call(trader, pool, 'submit', submitArgs(f.wallet.address, [request(REQUEST.withdraw, xlmAsset, I128_MAX)]), f.rule, false, { label: 'existing stranger exit of F' });
    say(`  existing path: tx ${existing.hash}, ledger ${existing.ledger}`);
    const fReturned = (await lumens(f.wallet.address)) - fBefore;
    const aReturned = (await lumens(addrOf('A'))) - (before2['A'] as bigint);
    say(`  returned to the wallet: F (existing code) ${Number(fReturned) / 1e7}, A (open sender) ${Number(aReturned) / 1e7}`);
    expect((await supplyOf(f.wallet.address)) === 0n, 'F: the position is 0');
    expect(fReturned >= 99n * UNIT && aReturned >= 99n * UNIT, 'both returned the whole position to the wallet');
    const difference = fReturned > aReturned ? fReturned - aReturned : aReturned - fReturned;
    expect(difference <= 100_000n, `the two returns differ by ${difference} stroops (interest between two ledgers)`);
    expect((await readRule(read, f.wallet.address))?.rule === f.rule, 'F: the exit rule is still installed');
  } finally {
    for (const child of children) await stop(child);
    await restore().catch((error: unknown) => say(`  clean up failed (market): ${error instanceof Error ? error.message : String(error)}`));
  }
  step('Restore: the market is back; wait for the alarms to go quiet');
  await quiet(NAMES);
  say('  all six alarms read 0 again');
  for (const child of children) say(`  ${child.name}: exit code ${child.proc.exitCode}, signal ${child.proc.signalCode}`);
}

if (import.meta.main) run(main);
