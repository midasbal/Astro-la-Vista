// "Check the replay yourself": the on-chain facts of the published replay, checked against Horizon, the test network's public history service.
// Pure logic with the fetch injected, so a browser button, a terminal script and the tests all run the same code. A reading that fails is
// "could not check", never "failed": only a transaction that was read and differs from the record is a mismatch.
import type { PublicExit, PublicReplay } from './replay-record.ts';
import { ledgersText } from './format.ts';

/** The public Horizon service of the test network (read only; it needs no key). */
export const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';

const HASH = /^[0-9a-f]{64}$/;

/** The address of one transaction on Horizon, or undefined when the hash is not a transaction hash. */
export const horizonTxUrl = (hash: string): string | undefined => (HASH.test(hash) ? `${HORIZON_TESTNET}/transactions/${hash}` : undefined);

/** The fields of a Horizon transaction that the check uses. */
interface HorizonTx {
  successful: boolean;
  ledger: number;
  source_account: string;
}

const isHorizonTx = (value: unknown): value is HorizonTx =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as HorizonTx).successful === 'boolean' &&
  Number.isInteger((value as HorizonTx).ledger) &&
  typeof (value as HorizonTx).source_account === 'string';

/** A fetch of one transaction: the JSON Horizon answers, or a throw when it could not be had. */
export type TxFetcher = (hash: string) => Promise<unknown>;

/** The fetcher over a `fetch` function (the browser's or Node's): one GET of one transaction, nothing else. */
export function horizonFetcher(fetchFn: typeof fetch): TxFetcher {
  return async (hash) => {
    const url = horizonTxUrl(hash);
    if (url === undefined) throw new Error('not a transaction hash');
    const response = await fetchFn(url, { method: 'GET', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Horizon answered ${response.status}`);
    return (await response.json()) as unknown;
  };
}

export type CheckState = 'ok' | 'mismatch' | 'unchecked' | 'none';

export interface CheckLine {
  name: 'succeeded' | 'ledger' | 'sender' | 'distance';
  state: CheckState;
  text: string;
}

export interface ExitVerdict {
  wallet: string;
  tx: string;
  /** `ok`: every check that applies passed. `mismatch`: something read from Horizon differs from the record. `unchecked`: Horizon could not be read. */
  state: 'ok' | 'mismatch' | 'unchecked';
  lines: CheckLine[];
}

const COULD_NOT = 'could not check';

function judgeOne(exit: PublicExit, tx: unknown, botSources: ReadonlySet<string>): CheckLine[] {
  const unchecked = (name: CheckLine['name'], what: string): CheckLine => ({ name, state: 'unchecked', text: `${what}: ${COULD_NOT}` });
  if (!isHorizonTx(tx)) {
    return [unchecked('succeeded', 'Succeeded'), unchecked('ledger', 'In the ledger the table says'), unchecked('sender', 'Sent by a paying account'), unchecked('distance', 'Distance from the alarm')];
  }
  const lines: CheckLine[] = [];
  lines.push(tx.successful ? { name: 'succeeded', state: 'ok', text: 'Succeeded on the network' } : { name: 'succeeded', state: 'mismatch', text: 'The network says this transaction did not succeed' });
  if (exit.ledger === undefined) lines.push({ name: 'ledger', state: 'none', text: 'The record names no ledger' });
  else lines.push(tx.ledger === exit.ledger ? { name: 'ledger', state: 'ok', text: `In ledger ${tx.ledger}, as the table says` } : { name: 'ledger', state: 'mismatch', text: `In ledger ${tx.ledger}, but the table says ${exit.ledger}` });
  if (exit.by === 'bot') {
    const known = botSources.has(tx.source_account);
    const named = exit.source === undefined || exit.source === tx.source_account;
    lines.push(
      known && named
        ? { name: 'sender', state: 'ok', text: "Sent from one of the bot's paying accounts, the one the table names" }
        : { name: 'sender', state: 'mismatch', text: known ? 'Sent from a bot paying account, but not the one the table names' : "Sent from an account that is not one of the bot's paying accounts" },
    );
  } else if (exit.source === undefined) {
    lines.push({ name: 'sender', state: 'none', text: 'The record names no paying account' });
  } else {
    lines.push(tx.source_account === exit.source ? { name: 'sender', state: 'ok', text: 'Sent from the paying account the table names (not a bot account: this is the owner\'s own withdrawal)' } : { name: 'sender', state: 'mismatch', text: 'Sent from a different account than the table names' });
  }
  // the distances: the ledger of the transaction (from Horizon) minus the ledger the record names for the trigger, and for the script's first read
  const distances: string[] = [];
  let bad = false;
  if (exit.deltaFromTrigger !== undefined && exit.triggerLedger !== undefined) {
    const got = tx.ledger - exit.triggerLedger;
    distances.push(`${ledgersText(got)} after the trigger`);
    if (got !== exit.deltaFromTrigger) bad = true;
  }
  if (exit.deltaFromRead !== undefined && exit.alarmSeenLedger !== undefined) {
    const got = tx.ledger - exit.alarmSeenLedger;
    distances.push(`${ledgersText(got)} after the script first read the alarm`);
    if (got !== exit.deltaFromRead) bad = true;
  }
  if (distances.length === 0) lines.push({ name: 'distance', state: 'none', text: 'No alarm distance to check for this transaction' });
  else lines.push(bad ? { name: 'distance', state: 'mismatch', text: `The ledger gives ${distances.join(' and ')}, which differs from the table` } : { name: 'distance', state: 'ok', text: `${distances.join(' and ')}, as the table says` });
  return lines;
}

/** Checks every transaction of the replay's exits. Never throws: a fetch that fails makes that exit "could not check". */
export async function verifyReplay(replay: PublicReplay, botSources: readonly string[], fetchTx: TxFetcher): Promise<ExitVerdict[]> {
  const sources = new Set(botSources);
  const out: ExitVerdict[] = [];
  for (const exit of replay.exits) {
    if (exit.tx === undefined) continue;
    let tx: unknown;
    try {
      tx = await fetchTx(exit.tx);
    } catch {
      tx = undefined;
    }
    const lines = judgeOne(exit, tx, sources);
    const state = lines.some((l) => l.state === 'mismatch') ? 'mismatch' : lines.some((l) => l.state === 'unchecked') ? 'unchecked' : 'ok';
    out.push({ wallet: exit.wallet.toUpperCase(), tx: exit.tx, state, lines });
  }
  return out;
}

/** One summary line over every verdict. */
export function summaryOf(verdicts: readonly ExitVerdict[]): string {
  if (verdicts.length === 0) return 'The record has no exit transactions to check.';
  const ok = verdicts.filter((v) => v.state === 'ok').length;
  const bad = verdicts.filter((v) => v.state === 'mismatch').length;
  const unchecked = verdicts.filter((v) => v.state === 'unchecked').length;
  if (bad > 0) return `${bad} of ${verdicts.length} transactions differ from the record.`;
  if (unchecked > 0) return `${ok} of ${verdicts.length} transactions checked out; ${unchecked} could not be checked (Horizon could not be read).`;
  return `All ${verdicts.length} transactions check out.`;
}

/** The words of the check, said once, for the page and the notes. */
export const VERIFY_TEXT = {
  heading: 'Check the replay yourself',
  intro: "This reads each exit transaction of the replay from Horizon, the test network's public history service, and ticks what it can see. Your browser asks Horizon directly; nothing is sent anywhere else.",
  checks:
    "For each transaction it checks: that it succeeded; that it is in the ledger the table says; that its source account is one of the bot's paying accounts (the list is in the repository's deployment record, under practice.botSources), or the account the table names for an owner's own withdrawal; and that the number of ledgers between the alarm and the exit matches the one shown.",
  cannot:
    "What it cannot check: the comparison of our model's numbers with what happened is our own computation, and the trigger ledgers come from our own record. A check that could not run says \"could not check\". That is not a failure: Horizon may be busy or out of reach.",
  retention:
    "The test network's RPC node keeps about 7 days of history, so around December 25 to 26 it will no longer hold these transactions. Horizon and stellar.expert keep them, which is why this check uses Horizon.",
  command: 'The same check from a terminal, in a copy of the repository: node scripts/verify-replay.ts. It reads the committed record and Horizon, takes no arguments, and sends nothing.',
  button: 'Check these transactions on Horizon',
  working: 'Checking...',
} as const;

/**
 * The one sentence under the board that the replay's own numbers give: how long the pool accepted the manipulated price before the borrow,
 * and how many ledgers before that the bot had the armed wallets out. Undefined when the record lacks what the sentence needs.
 */
export function replayFraming(replay: PublicReplay): string | undefined {
  const window = replay.window;
  if (window === undefined) return undefined;
  const pump = replay.steps.find((step) => step.id === 'pump');
  if (pump === undefined || pump.ledger === undefined) return undefined;
  const botExits = replay.exits.filter((exit) => exit.by === 'bot' && exit.ledger !== undefined && exit.ledger >= pump.ledger && exit.ledger <= window.acceptedLedger);
  if (botExits.length === 0) return undefined;
  const last = Math.max(...botExits.map((exit) => exit.ledger as number));
  const before = window.acceptedLedger - last;
  const who = botExits.length === 1 ? 'the armed wallet' : botExits.length === 2 ? 'both armed wallets' : `all ${botExits.length} armed wallets`;
  // a gap this short is too fast for anyone to act by hand; a longer one is not claimed to be
  const byHand = window.ledgers <= 2 ? ', too fast for anyone to withdraw by hand' : '';
  return `In the recorded rescue, the attacker borrowed ${ledgersText(window.ledgers)} (about ${window.seconds} seconds) after the pool accepted the manipulated price${byHand}. The bot had ${who} out ${ledgersText(before)} before the pool accepted that price.`;
}

/**
 * How fast the bot was in the recorded rescue, from the record: the ledgers between the alarm first being readable and the bot's exit landing,
 * for each exit the bot sent. Undefined when the record has none.
 */
export function replayReaction(replay: PublicReplay): string | undefined {
  const deltas = replay.exits.filter((exit) => exit.by === 'bot' && exit.deltaFromRead !== undefined).map((exit) => exit.deltaFromRead as number);
  if (deltas.length === 0) return undefined;
  const low = Math.min(...deltas);
  const high = Math.max(...deltas);
  const span = low === high ? ledgersText(low) : `${low} to ${high} ledgers`;
  const seconds = low === high ? `${low * 5}` : `${low * 5} to ${high * 5}`;
  return `In the recorded rescue, the bot's exits landed ${span} after the alarm could first be read, about ${seconds} seconds.`;
}
