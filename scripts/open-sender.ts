// The open sender: anyone can run this against the public network and it will rescue armed wallets in alarm. It needs no key of ours,
// no login and none of our servers; it finds the armed wallets from the public chain events, reads their alarms, and when one is in
// alarm it sends the wallet's own exit (money goes back to the wallet, nowhere else). The sender pays the network fee from its own
// account, a throwaway one made with friendbot unless you pass --key.
//
// Usage: node scripts/open-sender.ts --stack 1|2 [--wallet C...[:rule]]... [--from-events] [--key FILE] [--dry-run] [--once]
//   --stack 1|2     which practice stack (default 1)
//   --wallet        serve this wallet (repeat for more); with no --from-events, only these are served
//   --from-events   find armed wallets from the chain events (the default when no --wallet is given)
//   --key FILE      a secret key file (mode 600) that pays fees; without it throwaway accounts are made and funded by friendbot
//   --sources N     how many throwaway paying accounts (default 1, at most 8; one exit is in flight per paying account)
//   --dry-run       prepare and simulate every exit, show what would be sent, send nothing (alarm 6 observations are not sent either)
//   --once          read the alarms at each new ledger until every wallet in alarm has been handled (at most 20 ledgers), print the result and
//                   stop; without it, keep going until Ctrl-C
// Environment: STELLAR_RPC_URL (default the public testnet node). Nothing here ever prints a secret key.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import type { ExitTicket, TxSource } from '@astro/chain';
import { UserError } from '@astro/chain';
import { backoffMs, loadConfig, loadKeyFile, parseWallet, startService, withRetry } from '@astro/sender';
import type { Backend, ChainBackend, ExitOutcome, PreparedSend, WalletRef } from '@astro/sender';
import { run, say } from './lib/log.ts';

export interface Args {
  stack: '1' | '2';
  wallets: string[];
  fromEvents: boolean;
  key?: string;
  sources: number;
  dryRun: boolean;
  once: boolean;
}

export function parseArgs(argv: string[]): Args {
  const wallets: string[] = [];
  let stack: string | undefined;
  let key: string | undefined;
  let sources = 1;
  let fromEvents = false;
  let dryRun = false;
  let once = false;
  const value = (i: number, name: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UserError(`${name} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--stack') stack = value(i++, arg);
    else if (arg === '--wallet') wallets.push(value(i++, arg));
    else if (arg === '--key') key = value(i++, arg);
    else if (arg === '--sources') {
      const text = value(i++, arg);
      if (!/^[1-8]$/.test(text)) throw new UserError('--sources is a whole number from 1 to 8.');
      sources = Number(text);
    } else if (arg === '--from-events') fromEvents = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--once') once = true;
    else throw new UserError(`Unknown option ${arg}. See the top of scripts/open-sender.ts.`);
  }
  if (stack !== undefined && stack !== '1' && stack !== '2') throw new UserError('--stack is 1 or 2.');
  for (const wallet of wallets) {
    try {
      parseWallet(wallet);
    } catch {
      throw new UserError(`${wallet} is not a wallet: write the address, or the address, a colon and the rule number.`);
    }
  }
  if (key !== undefined && sources !== 1) throw new UserError('--key is one account: do not combine it with --sources.');
  return { stack: (stack ?? '1') as '1' | '2', wallets, fromEvents: fromEvents || wallets.length === 0, ...(key !== undefined ? { key } : {}), sources, dryRun, once };
}

/** Prepares every exit exactly as it would be sent (simulation, fee check, ceiling, ticket) but sends nothing and observes nothing. */
class DryBackend implements Backend {
  readonly prepared: Array<{ asset: string; amount: bigint; fee: number; cap: number; ticket: boolean }> = [];
  private readonly real: ChainBackend;
  constructor(real: ChainBackend) {
    this.real = real;
  }
  latestLedger = () => this.real.latestLedger();
  codeOf = (a: string) => this.real.codeOf(a);
  armedOf = (w: WalletRef) => this.real.armedOf(w);
  alarmOf = (w: WalletRef) => this.real.alarmOf(w);
  positionOf = (pool: string, wallet: string, asset: string) => this.real.positionOf(pool, wallet, asset);
  ticketFor = (w: WalletRef, pool: string, asset: string, amount: bigint) => this.real.ticketFor(w, pool, asset, amount);
  txStatus = (hash: string) => this.real.txStatus(hash);
  async observe(): Promise<void> {
    say('  (dry run: the alarm 6 observation is not sent)');
  }
  async prepareExit(source: TxSource, wallet: WalletRef, pool: string, asset: string, amount: bigint, options: { ledger: number; ticket?: ExitTicket }): Promise<PreparedSend> {
    const real = await this.real.prepareExit(source, wallet, pool, asset, amount, options);
    this.prepared.push({ asset, amount, fee: real.fee, cap: real.cap, ticket: options.ticket !== undefined });
    return {
      fee: real.fee,
      cap: real.cap,
      send: async (onSent) => {
        onSent('dry-run');
        return { hash: 'dry-run', ledger: options.ledger, feeCharged: real.fee };
      },
    };
  }
}

const I128_MAX = 2n ** 127n - 1n;

const show = (o: ExitOutcome): string =>
  o.hash !== undefined
    ? `alarm ${o.alarm}: ${o.hash === 'dry-run' ? 'WOULD EXIT' : 'EXITED'} ${o.amount === I128_MAX ? 'all' : (o.amount ?? '')} of ${o.asset ?? ''} (${o.hash === 'dry-run' ? 'simulated fee' : 'fee charged'} ${o.fee ?? 0} stroops)${o.hash === 'dry-run' ? '' : `, tx ${o.hash}, landed in ledger ${o.ledger}`}`
    : `alarm ${o.alarm}: nothing sent (${o.skipped ?? 'unknown'})`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const state = mkdtempSync(join(tmpdir(), 'open-sender-'));
  const config = { ...loadConfig(), stateDir: state, secretsDir: join(state, 'keys'), sources: args.sources, extra: args.wallets, concurrency: 16 };
  const keypairs = args.key !== undefined ? [loadKeyFile(args.key)] : Array.from({ length: args.sources }, () => Keypair.random());
  say(`Open sender on Stack ${args.stack}${args.dryRun ? ' (dry run: nothing will be sent)' : ''}. Paying account(s) ${keypairs.map((k) => k.publicKey()).join(', ')}${args.key === undefined ? ' (throwaways, funded by friendbot)' : ''}.`);
  let dry: DryBackend | undefined;
  const service = await startService(config, {
    only: [`stack${args.stack}`],
    keypairs,
    memoryOnly: true,
    noEvents: !args.fromEvents,
    sink: (line) => console.log(`  ${line}`),
    ...(args.dryRun ? { wrap: (real: ChainBackend) => (dry = new DryBackend(real)) } : {}),
  });
  const run1 = service.runs[0];
  if (run1 === undefined) throw new UserError('There is no such stack.');
  say(`Serving ${run1.served.length} armed wallet(s) on the pool ${run1.stack.pool}${run1.overflow > 0 ? ` (${run1.overflow} more than the cap are not served)` : ''}.`);
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => controller.abort());
  if (!args.once) {
    await service.run(controller.signal);
    return;
  }
  // read the alarms at each new ledger until every wallet has been handled; one that could not be handled yet (no free paying account) waits for the next ledger
  const finished = new Set<string>();
  const first = new Map<string, number>();
  const last = new Map<string, string>();
  let ledger = 0;
  for (let pass = 0; pass < 20 && finished.size < run1.served.length; ) {
    const now = await withRetry(() => run1.backend.latestLedger());
    if (now === ledger) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }
    ledger = now;
    pass += 1;
    await Promise.all(
      run1.served
        .filter((wallet) => !finished.has(`${wallet.account}:${wallet.rule}`))
        .map(async (wallet) => {
          const id = `${wallet.account}:${wallet.rule}`;
          let alarm = 0;
          for (let attempt = 0; ; attempt++) {
            try {
              alarm = await run1.backend.alarmOf(wallet);
              break;
            } catch (error) {
              if (attempt >= 3) {
                last.set(id, `could not read the alarm: ${(error as Error).message.split('\n')[0]}`);
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
            }
          }
          if (alarm === 0) {
            last.set(id, 'alarm 0, quiet');
            finished.add(id);
            return;
          }
          if (!first.has(id)) first.set(id, ledger);
          const outcome = await run1.engine.onAlarm(run1.policy, wallet, alarm, ledger);
          last.set(id, `${show(outcome)} (read at ledger ${ledger}, first alarm read at ledger ${first.get(id)})`);
          if (outcome.hash !== undefined || outcome.skipped === 'nothing to exit' || outcome.skipped === 'cleared') finished.add(id);
        }),
    );
  }
  await run1.engine.settled();
  say(`\nResult after ledger ${ledger}:`);
  for (const wallet of run1.served) say(`  ${wallet.account} rule ${wallet.rule}: ${last.get(`${wallet.account}:${wallet.rule}`) ?? 'not read'}`);
  if (dry !== undefined) say(`  (dry run: ${dry.prepared.length} exit(s) prepared and simulated, none sent)`);
}

if (import.meta.main) run(main);
