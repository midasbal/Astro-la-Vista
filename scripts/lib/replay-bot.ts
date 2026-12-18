// The final replay with the service's bot as the stranger. Waiting for the bot's exit, finding it again on the chain, naming who sent it,
// and the replay's own arguments. The decisions here are pure (the chain is reached only through the small `WaitIo` and the two readers
// at the end), so the tests can drive them with a made-up chain. Nothing here sends a transaction.
import { TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { eventsFrom } from '@astro/chain';
import { addr } from './chain.ts';
import type { Chain } from './chain.ts';
import { UserError } from './log.ts';

/** How long the script waits for the bot after it has read the alarm itself, in ledgers (about 5 s each). The alarm of a price jump lasts about 12 ledgers and the bot's measured delay is 3 or fewer. */
export const BOT_WAIT_LEDGERS = 8;
/** A shorter wait where the bot has little to do (an alarm that was already known, a wallet that holds nothing the bot can take out). */
export const BOT_WAIT_SHORT_LEDGERS = 5;

export interface ReplayArgs {
  run: number;
  /** 'bot': the service's bot sends the exits. 'script': the script sends them (`--no-bot`). */
  mode: 'bot' | 'script';
}

const USAGE = 'Usage: demo-replay.ts --run N [--no-bot]   (a fresh pool from setup-stack2.ts; --no-bot makes the script send the exits itself, for a run without a bot)';

/** Only `--run N` and `--no-bot` exist. Anything else stops the script before it writes anything. */
export function parseReplayArgs(argv: string[]): ReplayArgs {
  let run: number | undefined;
  let mode: ReplayArgs['mode'] = 'bot';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--no-bot') mode = 'script';
    else if (arg === '--run') {
      const value = argv[i + 1];
      if (value === undefined || !/^[1-9][0-9]{0,5}$/.test(value)) throw new UserError(USAGE);
      run = Number(value);
      i += 1;
    } else throw new UserError(`${USAGE}\nUnknown argument: ${arg.slice(0, 40)}`);
  }
  if (run === undefined) throw new UserError(USAGE);
  return { run, mode };
}

/** One `exit` event of the exit policy for a wallet, with the transaction that carried it. `reason` is the alarm the policy said it was sent under. */
export interface ExitSighting {
  ledger: number;
  rule: number;
  reason: number;
  txHash: string;
}

/** The oldest exit of this wallet's rule at or after `sinceLedger` that has not been claimed already (by an earlier step). */
export function chooseExit(found: readonly ExitSighting[], options: { sinceLedger: number; rule: number; taken: ReadonlySet<string> }): ExitSighting | undefined {
  return found
    .filter((event) => event.ledger >= options.sinceLedger && event.rule === options.rule && !options.taken.has(event.txHash))
    .sort((a, b) => a.ledger - b.ledger || a.txHash.localeCompare(b.txHash))[0];
}

export interface WaitIo {
  readExits(): Promise<ExitSighting[]>;
  latestLedger(): Promise<number>;
  sleep(ms: number): Promise<void>;
}

export type WaitResult = { kind: 'found'; sighting: ExitSighting; waitedLedgers: number } | { kind: 'timeout'; waitedLedgers: number };

/**
 * Waits for the policy's exit event for a wallet. `startLedger` is the ledger at which the script itself first read the alarm; the wait ends
 * `timeoutLedgers` after it. Before giving up it looks once more after a pause, because the node's event listing can trail the newest ledger.
 * `maxPolls` is a stop for a node that answers but never moves on (the ledger would then never reach the timeout).
 */
export async function waitForBotExit(
  io: WaitIo,
  options: { sinceLedger: number; rule: number; startLedger: number; timeoutLedgers: number; taken: ReadonlySet<string>; pollMs?: number; maxPolls?: number },
): Promise<WaitResult> {
  const pollMs = options.pollMs ?? 1200;
  const maxPolls = options.maxPolls ?? 400;
  const pick = async (): Promise<ExitSighting | undefined> => chooseExit(await io.readExits(), options);
  for (let poll = 0; poll < maxPolls; poll++) {
    const now = await io.latestLedger();
    const found = await pick();
    if (found !== undefined) return { kind: 'found', sighting: found, waitedLedgers: Math.max(0, now - options.startLedger) };
    if (now - options.startLedger >= options.timeoutLedgers) {
      await io.sleep(pollMs * 2);
      const last = await pick();
      const after = await io.latestLedger();
      if (last !== undefined) return { kind: 'found', sighting: last, waitedLedgers: Math.max(0, after - options.startLedger) };
      return { kind: 'timeout', waitedLedgers: Math.max(0, after - options.startLedger) };
    }
    await io.sleep(pollMs);
  }
  return { kind: 'timeout', waitedLedgers: Math.max(0, (await io.latestLedger()) - options.startLedger) };
}

export type SenderKind = 'bot' | 'script' | 'owner' | 'other' | 'unknown';

/** Who paid for and sent a transaction: one of the bot's paying accounts, the script's own fee payer, or someone else. */
export function classifySender(source: string | undefined, known: { bots: ReadonlySet<string>; script: ReadonlySet<string> }): SenderKind {
  if (source === undefined) return 'unknown';
  if (known.bots.has(source)) return 'bot';
  if (known.script.has(source)) return 'script';
  return 'other';
}

/** The exit's ledger against the two marks the script holds: its own first read of the alarm (can be later than the exit, then negative) and the trigger (the pump). */
export function exitTiming(exitLedger: number, marks: { alarmSeenLedger: number; triggerLedger: number }): { deltaFromRead: number; deltaFromTrigger: number } {
  return { deltaFromRead: exitLedger - marks.alarmSeenLedger, deltaFromTrigger: exitLedger - marks.triggerLedger };
}

/** The plain sentence a run prints for a found exit. */
export function describeSighting(who: string, sender: SenderKind, sighting: ExitSighting, timing: { deltaFromRead: number; deltaFromTrigger: number }): string {
  const read = timing.deltaFromRead < 0 ? `${-timing.deltaFromRead} ledgers before the script's own first read of the alarm` : `${timing.deltaFromRead} ledgers after the script's first read of the alarm`;
  return `${who.toUpperCase()}: exit sent by ${sender === 'bot' ? "the service's bot" : sender === 'script' ? 'the script' : sender}, ledger ${sighting.ledger} (alarm ${sighting.reason}), ${timing.deltaFromTrigger} ledgers after the trigger, ${read}: tx ${sighting.txHash}`;
}

/** What the private record says about how the replay was run. */
export interface ReplayMeta {
  mode: 'bot' | 'script';
  /** The first 12 characters of the commit the checkout is at, read from the `.git` files; 'unknown' when it cannot be read. */
  revision: string;
  botWaitLedgers: number;
  /** How many of the bot's paying accounts the manifest lists (public keys only). */
  botSources: number;
}

export function replayMeta(mode: 'bot' | 'script', commit: string | undefined, botSources: readonly string[]): ReplayMeta {
  return { mode, revision: commit === undefined ? 'unknown' : commit.slice(0, 12), botWaitLedgers: BOT_WAIT_LEDGERS, botSources: botSources.length };
}

// ------------------------------------------------------------------------------------------------------------------ the chain readers

/** The exit policy's `exit` events for one wallet from `sinceLedger` to now, with the hash of the transaction that carried each. */
export async function readExitSightings(chain: Chain, policy: string, account: string, sinceLedger: number): Promise<ExitSighting[]> {
  const latest = await chain.latestLedger();
  if (sinceLedger > latest) return [];
  const topics = [[xdr.ScVal.scvSymbol('exit').toXDR('base64'), addr(account).toXDR('base64'), '*']];
  const events = await eventsFrom(chain, [{ type: 'contract', contractIds: [policy], topics }], sinceLedger, latest);
  return events.map((event) => {
    const [, , rule] = event.topic.map((topic) => scValToNative(topic) as unknown);
    const data = scValToNative(event.value) as unknown;
    const reason = typeof data === 'object' && data !== null && 'reason' in data ? Number((data as { reason: unknown }).reason) : 0;
    return { ledger: event.ledger, rule: Number(rule), reason, txHash: event.txHash };
  });
}

/** The classic account that is the source of a landed transaction (the inner transaction's source for a fee bump), or undefined while the node does not know it. */
export async function readTxSource(chain: Chain, txHash: string, tries = 5): Promise<string | undefined> {
  for (let attempt = 0; attempt < tries; attempt++) {
    const response = await chain.server.getTransaction(txHash);
    if (response.status === 'SUCCESS' || response.status === 'FAILED') {
      const tx = TransactionBuilder.fromXDR(response.envelopeXdr, chain.network.passphrase);
      return 'innerTransaction' in tx ? tx.innerTransaction.source : tx.source;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return undefined;
}
