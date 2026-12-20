// The live timing proof of the exit bot as a service, on testnet, in the foreground: it starts `node scripts/serve.ts` (the service the
// container runs) with its state and keys in a scratch directory OUTSIDE the repository, and drives it through the bot service's timing scenarios.
// An independent reader (this script, one simulation per wallet per second, not the bot) records at which ledger each alarm first read
// non-zero (A). The bot's own log gives the ledger it first saw the alarm and the ledger each exit landed in (X, confirmed with getTransaction).
//   J1 J2 J3  a practice jump with one fresh armed wallet each
//   M3        a practice jump with three fresh armed wallets at once
//   L         a wallet armed seconds before the jump (discovery latency)
//   K         the service is killed with SIGKILL between seeing the alarm and sending; restarted; the wallet exits once
//   S         the service is stopped (SIGTERM), a wallet is armed and jumped meanwhile; the service is started with the alarm already on
// Testnet writes: our own wallets, our own practice market (restored after every jump), friendbot for this run's own accounts.
// Everything started here is stopped by process id before the script ends. No secret key is printed. The service log is kept in full.
//
// Usage: PROOF_DIR=<scratch dir outside the repo> SECRETS_DIR=/root/astro-secrets LOG=<evidence file> node scripts/phase4-timing-proof.ts [scenario ...]
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Asset, Operation, scValToNative } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, UserError, deployerKeypair, positionOf, readContextFor } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { deployWallet, fundWallet, prepareArming, readRule } from '@astro/wallet';
import type { PoolEnv, PoolRead, SmartWallet } from '@astro/wallet';
import { Throwaway } from '@astro/wallet/throwaway';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import { loadAccounts } from './lib/accounts.ts';
import { withRetry } from '@astro/sender';
import { tokenBalance } from './lib/blend.ts';
import { Chain, addr, bool, i128, u32 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { repoRoot } from './lib/paths.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const node = process.execPath;
const ALL = ['J1', 'J2', 'J3', 'M3', 'L', 'K', 'S'] as const;
type Scenario = (typeof ALL)[number];

function expect(condition: boolean, what: string): void {
  if (!condition) throw new UserError(`Check failed: ${what}`);
  say(`  ok: ${what}`);
}

type Line = Record<string, string | number>;

/** The service as a child process: every line it prints is kept and appended to the evidence file, and offered to a hook at once. */
class Service {
  lines: Line[] = [];
  proc: ChildProcess | undefined;
  exit: Promise<{ code: number | null; signal: string | null }> | undefined;
  hook: ((line: Line) => void) | undefined;
  startedAt = 0;
  readonly env: NodeJS.ProcessEnv;
  readonly file: string;
  constructor(env: NodeJS.ProcessEnv, file: string) {
    this.env = env;
    this.file = file;
  }

  start(label: string): void {
    appendFileSync(this.file, `=== ${new Date().toISOString()} service start: ${label} ===\n`);
    this.startedAt = Date.now();
    const proc = spawn(node, ['scripts/serve.ts'], { cwd: repoRoot, env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    let rest = '';
    const take = (chunk: Buffer): void => {
      rest += chunk.toString();
      const parts = rest.split('\n');
      rest = parts.pop() ?? '';
      for (const text of parts) {
        if (text.trim() === '') continue;
        appendFileSync(this.file, `${text}\n`);
        if (!text.startsWith('{')) continue;
        const line = JSON.parse(text) as Line;
        this.lines.push(line);
        this.hook?.(line);
      }
    };
    proc.stdout.on('data', take);
    proc.stderr.on('data', take);
    this.exit = new Promise((resolveExit) => proc.on('exit', (code, signal) => resolveExit({ code, signal })));
  }

  get running(): boolean {
    return this.proc !== undefined && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  async stop(signal: 'SIGTERM' | 'SIGKILL'): Promise<{ code: number | null; signal: string | null }> {
    if (!this.proc || !this.exit) throw new UserError('The service was not started.');
    if (this.running) this.proc.kill(signal);
    const result = await Promise.race([this.exit, pause(60_000).then(() => 'late' as const)]);
    if (result === 'late') {
      this.proc.kill('SIGKILL');
      return this.exit;
    }
    return result;
  }

  async waitFor(what: string, pred: (line: Line) => boolean, seconds: number, from = 0): Promise<Line> {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      const found = this.lines.slice(from).find(pred);
      if (found) return found;
      if (!this.running) throw new UserError(`The service stopped while waiting for ${what}: ${JSON.stringify(this.lines.at(-1))}`);
      await pause(200);
    }
    throw new UserError(`Timed out waiting for ${what}.`);
  }

  of(event: string, wallet?: string, from = 0): Line[] {
    return this.lines.slice(from).filter((l) => l.event === event && (wallet === undefined || l.wallet === wallet));
  }
}

interface Armed {
  name: string;
  wallet: SmartWallet;
  address: string;
  rule: number;
  armedLedger: number;
}

interface Measure {
  name: string;
  jump: number;
  /** Independent reader: first ledger the alarm read non-zero. */
  a: number | undefined;
  /** The bot's first `alarm` event for the wallet (its ledger field). */
  bot: number | undefined;
  /** Ledger the exit landed in, from getTransaction(hash). */
  x: number | undefined;
  hash: string | undefined;
  /** Ledger of the first read where the alarm was no longer 3 after having been 3. */
  accepted: number | undefined;
  exits: number;
}

async function main(): Promise<void> {
  const dir = process.env.PROOF_DIR;
  const evidence = process.env.LOG;
  if (!dir || !evidence) throw new UserError('Set PROOF_DIR (a scratch directory outside the repository) and LOG (the file for the service log).');
  const scratch = resolve(dir);
  if (!relative(repoRoot, scratch).startsWith('..')) throw new UserError('PROOF_DIR must be outside the repository.');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const wanted = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : [...ALL]) as Scenario[];

  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest) throw new UserError('There is no deployment manifest.');
  const config = buildAppConfig(manifest, { commit: 'timing proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const policy = one.policy as string;
  const pool = one.pool as string;
  const xlmAsset = one.assets['XLM'] as string;
  const market = manifest.contracts.practiceMarket?.id;
  if (!market) throw new UserError('The practice market is not set up.');
  const trader = (await loadAccounts(chain)).trader;
  const xlm = Asset.native().contractId(network.passphrase);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  const env: PoolEnv = { chain, payer, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const readEnv: PoolRead = { chain, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const ctx = readContextFor(chain, one, DEPLOYER_ADDRESS);
  const supplyOf = async (account: string): Promise<bigint> => (await positionOf(ctx, pool, account, xlmAsset)).value;
  const lumens = (account: string): Promise<bigint> => tokenBalance(chain, DEPLOYER_ADDRESS, xlm, account);

  /** One independent read: the alarm and the ledger the node says the answer is from. */
  const sample = async (w: Armed): Promise<{ value: number; ledger: number }> => {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract: policy, function: 'alarm', args: [addr(w.address), u32(w.rule)] }));
    if (!('result' in sim) || !sim.result) throw new UserError('alarm returned nothing');
    return { value: Number(scValToNative(sim.result.retval)), ledger: sim.latestLedger };
  };

  const service = new Service(
    {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'production',
      BOT_STATE_DIR: join(scratch, 'state'),
      BOT_SECRETS_DIR: join(scratch, 'state', 'keys'),
      KEEPER_STATE_DIR: join(scratch, 'state', 'keeper'),
      BOT_KEEPER_FIRST_SEC: '20',
      ...(process.env.STELLAR_RPC_URL ? { STELLAR_RPC_URL: process.env.STELLAR_RPC_URL } : {}),
    },
    evidence,
  );

  let counter = 0;
  const arm = async (): Promise<Armed> => {
    counter += 1;
    const name = `W${counter}`;
    const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(newSoftPasskey()));
    await fundWallet({ chain, payer, xlm }, made.wallet.address, 150n * UNIT);
    const prepared = await prepareArming(env, made.wallet, { symbol: 'XLM', amount: 100n * UNIT, level: 0 });
    const armed = await prepared.prepared.confirm();
    const found = await readRule(readEnv, made.wallet.address);
    if (found === undefined) throw new UserError(`${name} has no exit rule after arming.`);
    say(`  ${name}: ${made.wallet.address} rule ${found.rule}, armed in ledger ${armed.ledger}, arm tx ${armed.hash}`);
    return { name, wallet: made.wallet, address: made.wallet.address, rule: found.rule, armedLedger: armed.ledger };
  };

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
  const quiet = async (wallets: Armed[]): Promise<void> => {
    const deadline = Date.now() + 420_000;
    while (Date.now() < deadline) {
      const values = await Promise.all(wallets.map(async (w) => (await withRetry(() => sample(w))).value));
      if (values.every((v) => v === 0)) return;
      await pause(5000);
    }
    throw new UserError('The alarms did not go quiet in 420 s.');
  };

  /** The ledger a transaction closed in, asked of the node (not taken from the bot's log). */
  const landedLedger = async (hash: string): Promise<number | undefined> => {
    for (let i = 0; i < 20; i += 1) {
      const found = await chain.server.getTransaction(hash);
      if (found.status === 'SUCCESS') return found.ledger;
      if (found.status === 'FAILED') return undefined;
      await pause(1000);
    }
    return undefined;
  };

  const measures: Measure[] = [];
  const traces: string[] = [];
  const results: string[] = [];

  /** Watches the wallets after a jump until every one has an exit landed in the bot's log and the accepted-price ledger is known (or time runs out). */
  const observe = async (label: string, wallets: Armed[], jumped: { ledger: number }, from: number, seconds = 300): Promise<Measure[]> => {
    const rows = new Map<string, Measure>(wallets.map((w) => [w.address, { name: `${label}/${w.name}`, jump: jumped.ledger, a: undefined, bot: undefined, x: undefined, hash: undefined, accepted: undefined, exits: 0 }]));
    const trace = new Map<string, string[]>(wallets.map((w) => [w.address, []]));
    const last = new Map<string, number>();
    const seen3 = new Set<string>();
    let worstLag = 0;
    const deadline = Date.now() + seconds * 1000;
    let doneAt = 0;
    while (Date.now() < deadline) {
      const [latest, samples] = await Promise.all([withRetry(() => chain.latestLedger()).catch(() => undefined), Promise.all(wallets.map((w) => withRetry(() => sample(w)).catch(() => undefined)))]);
      if (latest === undefined) {
        await pause(1000);
        continue;
      }
      wallets.forEach((w, i) => {
        const s = samples[i];
        const row = rows.get(w.address) as Measure;
        if (!s) return;
        worstLag = Math.max(worstLag, latest - s.ledger);
        if (last.get(w.address) !== s.value) {
          last.set(w.address, s.value);
          trace.get(w.address)?.push(`${s.ledger}:${s.value}`);
        }
        if (s.value > 0 && row.a === undefined) row.a = s.ledger;
        if (s.value === 3) seen3.add(w.address);
        if (seen3.has(w.address) && s.value !== 3 && row.accepted === undefined) row.accepted = s.ledger;
      });
      for (const w of wallets) {
        const row = rows.get(w.address) as Measure;
        row.bot = service.of('alarm', w.address, from)[0]?.ledger as number | undefined;
        const landed = service.of('landed', w.address, from);
        row.exits = landed.length;
        if (landed[0]) {
          row.hash = String(landed[0].hash);
        }
      }
      const exited = [...rows.values()].every((r) => r.hash !== undefined);
      const priced = [...rows.values()].every((r) => r.accepted !== undefined);
      if (exited && priced && doneAt === 0) doneAt = Date.now() + 20_000;
      if (doneAt !== 0 && Date.now() > doneAt) break;
      await pause(1000);
    }
    for (const w of wallets) {
      const row = rows.get(w.address) as Measure;
      if (row.hash) row.x = await landedLedger(row.hash);
      traces.push(`${label}/${w.name} alarm as the reader saw it (ledger:value, changes only): ${trace.get(w.address)?.join(' ')}`);
    }
    traces.push(`${label}: worst gap between getLatestLedger and the ledger of the simulation answer: ${worstLag}`);
    measures.push(...rows.values());
    return [...rows.values()];
  };

  const report = (rows: Measure[]): void => {
    say('\n  wallet | jump | A (reader first non-zero) | bot first saw | X (exit landed) | X - A | accepted | X < accepted | exits | tx');
    for (const r of rows) {
      const delta = r.x !== undefined && r.a !== undefined ? r.x - r.a : NaN;
      const before = r.x !== undefined && r.accepted !== undefined ? r.x < r.accepted : 'n/a';
      say(`  ${r.name} | ${r.jump} | ${r.a} | ${r.bot} | ${r.x} | ${delta} | ${r.accepted} | ${before} | ${r.exits} | ${r.hash}`);
    }
  };

  const verifyExited = async (w: Armed, before: bigint): Promise<void> => {
    expect((await supplyOf(w.address)) === 0n, `${w.name}: the position is 0`);
    const gained = (await lumens(w.address)) - before;
    expect(gained >= 99n * UNIT, `${w.name}: the funds are in the wallet itself (+${Number(gained) / 1e7} lumens)`);
    expect((await readRule(readEnv, w.address))?.rule === w.rule, `${w.name}: the exit rule is still installed`);
  };

  /** A jump with the wallets already armed and discovered by the service, then everything put back. */
  const jumpRun = async (label: string, wallets: Armed[]): Promise<void> => {
    step(`${label}: ${wallets.length} armed wallet(s), practice jump, service running`);
    await quiet(wallets);
    for (const w of wallets) await service.waitFor(`${w.name} to be admitted`, (l) => l.event === 'admitted' && l.wallet === w.address, 120);
    const before = new Map<string, bigint>();
    for (const w of wallets) before.set(w.address, await lumens(w.address));
    const from = service.lines.length;
    const jumped = await jump();
    const rows = await observe(label, wallets, jumped, from);
    report(rows);
    try {
      for (const w of wallets) {
        expect((rows.find((r) => r.name === `${label}/${w.name}`)?.exits ?? 0) === 1, `${w.name}: exactly one exit in the service log`);
        await verifyExited(w, before.get(w.address) as bigint);
      }
    } finally {
      await restore();
    }
    await quiet(wallets);
    say('  market restored, alarms read 0');
  };

  // ---------------------------------------------------------------- start the service
  step(`Start the service (state and keys in ${scratch}, outside the repository); the keeper child runs once, 20 s after the start`);
  service.start('first');
  await service.waitFor('the start line', (l) => l.event === 'start', 240);
  const sources = service.lines.filter((l) => l.event === 'keys' && typeof l.source === 'string').map((l) => String(l.source));
  say(`  service up: ${sources.length - 1} paying accounts for the bot and one for the keeper (public keys are in the service log)`);
  const spendBefore = new Map<string, bigint>();
  for (const s of sources) spendBefore.set(s, await lumens(s).catch(() => 0n));
  await service.waitFor('the liveness observation', (l) => l.event === 'liveness', 120);
  say('  the first on-chain proof of life was written');
  await service.waitFor('the keeper pass to end', (l) => l.event === 'keeper' && String(l.reason).startsWith('pass ended'), 900);
  say(`  keeper: ${JSON.stringify(service.of('keeper').map((l) => l.reason))}`);

  const fleet: Armed[] = [];
  try {
    if (wanted.includes('J1') || wanted.includes('J2') || wanted.includes('J3')) {
      for (const label of ['J1', 'J2', 'J3'] as const) {
        if (!wanted.includes(label)) continue;
        const w = await arm();
        fleet.push(w);
        await jumpRun(label, [w]);
      }
    }
    if (wanted.includes('M3')) {
      const three: Armed[] = [];
      for (let i = 0; i < 3; i += 1) three.push(await arm());
      fleet.push(...three);
      await jumpRun('M3', three);
    }
    if (wanted.includes('L')) {
      step('L: a wallet armed seconds before the jump (discovery latency)');
      await quiet(fleet.slice(-1));
      const w = await arm();
      fleet.push(w);
      const before = await lumens(w.address);
      const from = service.lines.length;
      const jumped = await jump();
      say(`  armed in ledger ${w.armedLedger}, jump in ledger ${jumped.ledger}: ${jumped.ledger - w.armedLedger} ledgers (${(jumped.ledger - w.armedLedger) * 5} s) later`);
      const rows = await observe('L', [w], jumped, from);
      const admitted = service.of('admitted', w.address, from)[0];
      say(`  the service admitted the wallet at ledger ${admitted?.ledger} (${Number(admitted?.ledger) - w.armedLedger} ledgers after the arming landed)`);
      report(rows);
      try {
        expect(rows[0]?.exits === 1, 'L: exactly one exit');
        await verifyExited(w, before);
      } finally {
        await restore();
      }
      await quiet([w]);
    }
    if (wanted.includes('K')) {
      step('K: SIGKILL between seeing the alarm and sending, then restart');
      await quiet(fleet.slice(-1));
      const w = await arm();
      fleet.push(w);
      await service.waitFor('K wallet admitted', (l) => l.event === 'admitted' && l.wallet === w.address, 120);
      const before = await lumens(w.address);
      const from = service.lines.length;
      let killed: Promise<{ code: number | null; signal: string | null }> | undefined;
      let sentBeforeKill = false;
      service.hook = (line) => {
        if (killed || line.wallet !== w.address) return;
        if (line.event === 'sent') sentBeforeKill = true;
        if (line.event === 'alarm') killed = service.stop('SIGKILL');
      };
      const jumped = await jump();
      const deadline = Date.now() + 240_000;
      while (!killed && Date.now() < deadline) await pause(200);
      service.hook = undefined;
      if (!killed) throw new UserError('The service never logged an alarm for the K wallet.');
      const dead = await killed;
      const afterKill = service.lines.filter((l) => l.wallet === w.address).map((l) => String(l.event));
      say(`  killed: exit ${JSON.stringify(dead)}; the log for the wallet at that moment: ${afterKill.join(', ')}`);
      expect(!sentBeforeKill && !afterKill.includes('sent') && !afterKill.includes('landed'), 'the service died after "alarm" and before "sent" (nothing was sent yet)');
      const killedAt = service.lines.length;
      service.start('restart after SIGKILL');
      const restartFrom = service.lines.length;
      const rows = await observe('K', [w], jumped, restartFrom, 240);
      const row = rows[0] as Measure;
      row.bot = service.of('alarm', w.address, from)[0]?.ledger as number | undefined;
      const exitsAll = service.lines.filter((l) => l.event === 'landed' && l.wallet === w.address).length;
      const sentsAll = service.lines.filter((l) => l.event === 'sent' && l.wallet === w.address).length;
      say(`  after the restart: sent ${sentsAll} time(s) in all, landed ${exitsAll} time(s) in all (log lines before the kill: ${killedAt})`);
      say(`  the service log of the restart for the wallet: ${service.lines.slice(restartFrom).filter((l) => l.wallet === w.address).map((l) => `${l.event}@${l.ledger ?? ''}`).join(' ')}`);
      report(rows);
      try {
        expect(sentsAll === 1 && exitsAll === 1, 'K: exactly one send and one exit in all of the service logs, over the kill and the restart');
        expect(row.accepted === undefined || (row.x !== undefined && row.x < row.accepted), 'K: the exit landed before the price was accepted');
        await verifyExited(w, before);
      } finally {
        await restore();
      }
      await quiet([w]);
    }
    if (wanted.includes('S')) {
      step('S: the service is off when the alarm turns on; it is started with the alarm already on');
      const stopped = await service.stop('SIGTERM');
      say(`  clean stop: ${JSON.stringify(stopped)}; last lines: ${service.lines.slice(-3).map((l) => l.event).join(', ')}`);
      expect(stopped.code === 0, 'the service stopped cleanly with exit code 0 on SIGTERM');
      expect(service.lines.some((l) => l.event === 'shutdown') && service.lines.some((l) => l.event === 'stop'), 'the log has the shutdown and stop lines');
      await quiet(fleet.slice(-1));
      const w = await arm();
      fleet.push(w);
      const before = await lumens(w.address);
      const jumped = await jump();
      let a: number | undefined;
      const deadline = Date.now() + 120_000;
      while (a === undefined && Date.now() < deadline) {
        const s = await withRetry(() => sample(w));
        if (s.value > 0) a = s.ledger;
        else await pause(1000);
      }
      say(`  the alarm is on at ledger ${a} (jump ${jumped.ledger}) and no service is running`);
      const startLedger = await withRetry(() => chain.latestLedger());
      const from = service.lines.length;
      service.start('started with the alarm already on');
      const rows = await observe('S', [w], jumped, from, 240);
      say(`  the service was started at about ledger ${startLedger}; the exit landed in ledger ${rows[0]?.x}`);
      report(rows);
      try {
        expect(rows[0]?.exits === 1, 'S: exactly one exit');
        await verifyExited(w, before);
      } finally {
        await restore();
      }
      await quiet([w]);
    }
  } finally {
    await restore().catch((error: unknown) => say(`  clean up failed (market): ${error instanceof Error ? error.message : String(error)}`));
  }

  // ---------------------------------------------------------------- the numbers and the spending
  step('Spending of the service (balance of each paying account now against after the start)');
  let spent = 0n;
  for (const s of sources) spent += (spendBefore.get(s) ?? 0n) - (await lumens(s).catch(() => 0n));
  say(`  all paying accounts together spent ${Number(spent) / 1e7} lumens since start (limits: 20 an hour, 100 a day); heartbeats: ${service.of('heartbeat').length}`);
  const budgetLines = service.lines.filter((l) => l.event === 'budget');
  say(`  budget refusals in the log: ${budgetLines.length}`);
  const perWallet = new Map<string, number>();
  for (const l of service.lines.filter((l2) => l2.event === 'landed')) perWallet.set(String(l.wallet), (perWallet.get(String(l.wallet)) ?? 0) + 1);
  say(`  exits per wallet over all runs: ${[...perWallet.values()].join(' ')} (no wallet more than once: ${[...perWallet.values()].every((n) => n === 1)})`);

  step('All results');
  report(measures);
  for (const line of traces) say(`  ${line}`);
  for (const line of results) say(line);
  const stopped = await service.stop('SIGTERM');
  say(`\nService stopped: ${JSON.stringify(stopped)}`);
  void sources;
}

if (import.meta.main) run(main);
