// The landing's "Check it yourself" band: three checks of the recorded rescue, each a link and one line on what you will see. Everything that is a
// hash or an address is taken from the committed replay record (and the stack from the deployment's own configuration), never typed: when the record lacks
// what a check needs, there is no band, not a band with a made-up hash. The words below hold no digit.
import type { PublicReplay } from '@astro/chain/replay';
import { walletName } from '../lib/wallet-names.ts';

/** The explorer for a transaction on the test network: stellar.expert, a public explorer with a documented address form (the same the app's own pages use). */
export const explorerTxUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;

export const VERIFY_WORDS = {
  label: 'Verify',
  heading: 'Check it yourself.',
  intro: 'Three checks of the recorded rescue. None of them needs us.',
  explorer: { title: 'Read the exit', line: 'The bot\'s exit for {W} on a public explorer: the call, the amount and who paid.', link: 'Open on stellar.expert' },
  verify: { title: 'Check the record', line: 'Your browser reads each exit from Horizon, the network\'s public history, and ticks success, ledger and sender.', link: 'Run the check', href: '/rescue#verify' },
  status: { title: 'See the wallet now', line: 'Reads {W} from the chain just now: its exit rule, its alarm and what it holds in the pool.', left: 'Reads {W} from the chain just now. Nothing is left in the pool: the money is back in the wallet.', alarm: ' If its alarm shows on, that is the pool now, not the rescue.', link: 'Open the status page' },
  note: 'The test network is sometimes reset, and an explorer then loses its history. The record on /rescue stays.',
} as const;

export interface VerifyCheck {
  readonly id: 'explorer' | 'verify' | 'status';
  readonly title: string;
  readonly line: string;
  readonly link: { readonly text: string; readonly href: string; readonly external: boolean };
  /** the hash or address the check is about, whole (the link and the accessible name carry it), and shortened for the eye */
  readonly code?: { readonly full: string; readonly short: string; readonly label: string };
}

export interface Verify {
  readonly label: string;
  readonly heading: string;
  readonly intro: string;
  readonly checks: readonly VerifyCheck[];
  readonly note: string;
}

/** A long hash or address for the eye: the first and last characters, with the whole value in the link and the accessible name. */
export const shorten = (value: string, head = 8, tail = 6): string => (value.length <= head + tail + 1 ? value : `${value.slice(0, head)}\u2026${value.slice(-tail)}`);

/** The stack whose recorded run is this replay (its run number and its pool), or undefined. */
export function stackOfRun(replay: PublicReplay, stacks: readonly { id: string; runs?: readonly { run: number; pool: string; served?: boolean }[] }[]): string | undefined {
  // only a served run: the status page looks for a wallet's exit rule on the stack's served runs (the default run first), so a wallet of a run that is not served reads as "not armed"
  return stacks.find((s) => (s.runs ?? []).some((r) => r.run === replay.run && r.pool === replay.pool && r.served === true))?.id;
}

const CONTRACT = /^C[A-Z2-7]{55}$/;
const TX = /^[0-9a-f]{64}$/;

export function buildVerify(replay: PublicReplay, stacks: readonly { id: string; runs?: readonly { run: number; pool: string; served?: boolean }[] }[]): Verify | undefined {
  // the wallet: the first armed wallet the bot exited in the recorded rescue (the one the trust card shows too)
  const exit = replay.exits.find((e) => e.by === 'bot' && e.alarm !== undefined && e.alarm >= 2 && e.tx !== undefined && TX.test(e.tx) && replay.steps.some((s) => s.id === `arm-${e.wallet.toLowerCase()}`));
  if (exit === undefined || exit.tx === undefined) return undefined;
  const wallet = replay.wallets.find((w) => w.wallet.toLowerCase() === exit.wallet.toLowerCase() && w.role === 'armed');
  const stack = stackOfRun(replay, stacks);
  if (wallet === undefined || wallet.address === undefined || !CONTRACT.test(wallet.address) || stack === undefined) return undefined;
  const name = walletName(wallet.wallet);
  // said only when the record says it: the wallet put its supply out of the pool and holds what came back (the pool is untouched by the site, so it stays true)
  const nothingLeft = /^\d+$/.test(wallet.stillInPool) && BigInt(wallet.stillInPool) === 0n && /^\d+$/.test(wallet.returned) && BigInt(wallet.returned) > 0n;
  const w = VERIFY_WORDS;
  const fill = (s: string): string => s.replace('{W}', name);
  return {
    label: w.label,
    heading: w.heading,
    intro: w.intro,
    checks: [
      { id: 'explorer', title: w.explorer.title, line: fill(w.explorer.line), link: { text: w.explorer.link, href: explorerTxUrl(exit.tx), external: true }, code: { full: exit.tx, short: shorten(exit.tx), label: `Transaction ${exit.tx}` } },
      { id: 'verify', title: w.verify.title, line: w.verify.line, link: { text: w.verify.link, href: w.verify.href, external: false } },
      { id: 'status', title: w.status.title, line: fill(nothingLeft ? w.status.left : w.status.line) + w.status.alarm, link: { text: w.status.link, href: `/check/${wallet.address}?stack=${stack}`, external: false }, code: { full: wallet.address, short: shorten(wallet.address), label: `Wallet ${wallet.address}` } },
    ],
    note: w.note,
  };
}
