// Tops up the bot's paying accounts with testnet lumens, so that they can pay for exits when the network's storage price is high (notes/47:
// a wallet's first exit costs about 26 lumens at 101 percent of the network's storage target).
//
// Usage: node scripts/topup-bot-sources.ts --accounts FILE [--target LUMENS] [--from NAME] [--record] [--send]
//   --accounts FILE   a text file with the paying accounts' PUBLIC keys (the 17 `keys` lines of the service's first start; any text works, every
//                     key of the form G... in it is read; the keeper's fee-payer may be among them)
//   --target LUMENS   the balance each account is brought up to (default 1000). Accounts at or above it get nothing.
//   --from NAME       which of our own keys pays: operator (default), pool-admin, trader, filler
//   --record          write the public keys into deployments/testnet.json (`practice.botSources`) so that check-live reads their balances
//   --send            really send the payments. Without it nothing is sent: the plan is printed (a dry run).
// Environment: SECRETS_DIR (required: the directory with the keys; only the paying key is read).
// Prints public keys (shortened) and amounts only. The payments go to accounts that already exist; an account that does not exist is left out and named.
import { Operation, Asset } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { UserError } from '@astro/chain';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { loadKey } from './lib/keys.ts';
import type { KeyName } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';

const PAYERS: readonly KeyName[] = ['operator', 'pool-admin', 'trader', 'filler'];
/** What the paying key keeps for itself, in lumens. */
const KEEP = 500;
/** The most one payment holds (one transaction carries up to 100 operations; 20 keeps it small). */
const PER_TRANSACTION = 20;
const KEY = /G[A-Z2-7]{55}/g;

export interface Options {
  accounts: string;
  target: number;
  from: KeyName;
  record: boolean;
  send: boolean;
}

export function parseArgs(argv: readonly string[]): Options {
  const out: Options = { accounts: '', target: 1000, from: 'operator', record: false, send: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new UserError(`${flag} needs a value.`);
      return next;
    };
    if (flag === '--accounts') out.accounts = value();
    else if (flag === '--target') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 100 || n > 9000) throw new UserError('--target must be a whole number of lumens from 100 to 9000.');
      out.target = n;
    } else if (flag === '--from') {
      const name = value() as KeyName;
      if (!PAYERS.includes(name)) throw new UserError(`--from must be one of ${PAYERS.join(', ')}.`);
      out.from = name;
    } else if (flag === '--record') out.record = true;
    else if (flag === '--send') out.send = true;
    else throw new UserError(`Unknown argument ${flag}. See the top of scripts/topup-bot-sources.ts.`);
  }
  if (out.accounts === '') throw new UserError('--accounts FILE is required: a text file with the paying accounts\' public keys.');
  return out;
}

/** Every distinct public key in a text, in order of appearance. */
export function keysIn(text: string): string[] {
  return [...new Set(text.match(KEY) ?? [])];
}

export interface Plan {
  account: string;
  balance: number | undefined;
  /** Lumens to send (0 when the account is at its target; undefined when it does not exist). */
  send: number | undefined;
}

/** What each account needs to reach the target. A missing account gets nothing and is named. */
export function planTopUp(balances: ReadonlyMap<string, number | undefined>, target: number): Plan[] {
  return [...balances].map(([account, balance]) => ({ account, balance, send: balance === undefined ? undefined : Math.max(0, Math.ceil(target - balance)) }));
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const network = loadNetwork();
  const chain = new Chain(network);
  const keys = keysIn(readFileSync(options.accounts, 'utf8'));
  if (keys.length === 0) throw new UserError(`${options.accounts} holds no public key (G followed by 55 characters).`);
  step(`${keys.length} accounts, target ${options.target} lumens each, ${options.send ? 'SENDING' : 'dry run (nothing is sent; add --send to send)'}`);
  const balances = new Map<string, number | undefined>();
  for (const key of keys) balances.set(key, await chain.xlmBalance(key));
  const plan = planTopUp(balances, options.target);
  for (const item of plan) say(`  ${item.account.slice(0, 6)}...${item.account.slice(-4)}  holds ${item.balance === undefined ? 'nothing (no such account)' : `${item.balance.toFixed(1)} lumens`}  ${item.send === undefined ? 'left out' : item.send === 0 ? 'enough' : `needs ${item.send}`}`);
  const total = plan.reduce((sum, item) => sum + (item.send ?? 0), 0);
  const payer = loadKey(network.secretsDir, options.from);
  const payerBalance = (await chain.xlmBalance(payer.publicKey())) ?? 0;
  say(`\n  total to send: ${total} lumens; ${options.from} (${payer.publicKey().slice(0, 6)}...) holds ${payerBalance.toFixed(1)} and keeps ${KEEP}`);
  if (options.record) {
    const manifest = readManifest(undefined, network.passphrase);
    if (manifest === undefined) throw new UserError('There is no deployment record to write to.');
    manifest.practice = { ...(manifest.practice ?? {}), botSources: plan.filter((item) => item.balance !== undefined).map((item) => item.account) } as typeof manifest.practice;
    say(writeManifest(manifest) ? '  recorded the public keys in deployments/testnet.json (practice.botSources)' : '  already recorded');
  }
  if (total === 0) return say('  nothing to send');
  if (total > payerBalance - KEEP) throw new UserError(`${options.from} holds ${payerBalance.toFixed(1)} lumens; ${total} is more than it can send and keep ${KEEP}. Use a smaller --target.`);
  if (!options.send) return say('  dry run: nothing sent');
  const due = plan.filter((item) => item.send !== undefined && item.send > 0);
  for (let i = 0; i < due.length; i += PER_TRANSACTION) {
    const batch = due.slice(i, i + PER_TRANSACTION);
    const hash = await chain.sendClassic(
      payer,
      batch.map((item) => Operation.payment({ destination: item.account, asset: Asset.native(), amount: String(item.send) })),
      `top up ${batch.length} paying accounts`,
    );
    say(`  sent ${batch.reduce((sum, item) => sum + (item.send ?? 0), 0)} lumens to ${batch.length} accounts: tx ${hash}`);
  }
}

if (import.meta.main) run(main);
