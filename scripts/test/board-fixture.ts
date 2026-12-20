// A board shaped like the real one. It is built from the code that writes the board's sentences (the judge functions, `exitsFrom` and `knownWallets` of packages/chain/src/board.ts and
// `exitCauseText`), fed with values like the ones a live read gives (the committed replay record for the wallets' addresses and labels). The sentences that readBoard and readHealth
// write inline are copied here word for word and pinned against the sources by live-fixture.test.ts, so a change of wording there fails the test until the copy is updated.
// Nothing here makes a request.
import { readFileSync } from 'node:fs';
import type { PublicReplay } from '@astro/chain/replay';
import { boardPriceText, exitsFrom, judgeBoardCover, judgeDebt, judgeDivergence, judgePrices, knownWallets, ledgersText } from '@astro/chain';
import type { BoardReport, BoardStackReport, ParsedEvent } from '@astro/chain';

const record = JSON.parse(readFileSync(new URL('../../apps/web/src/replay/published.json', import.meta.url), 'utf8')) as PublicReplay;
const addressOf = (key: string): string => record.wallets.find((w) => w.wallet === key)?.address as string;

export const FIXTURE_LEDGER = 6_340_200;
const NOW = 1_766_000_000;
const POLICY = { stack1: 'CPOLICYSTACK1', stack2: 'CPOLICYSTACK2' } as const;
const CHECK = { stack1: 'GCHECKWALLETSTACK1', stack2: 'GCHECKWALLETSTACK2RUN5' };
const PROBE = 'GPROBEWALLET';
const OTHER = 'GSOMEBODYELSE';
export const BOT_SOURCE = 'GBOTPAYER';

function stackReport(id: 'stack1' | 'stack2', opts: { queued: bigint; poolPrice: bigint; referencePrice: bigint }): BoardStackReport {
  const price = judgePrices([{ symbol: 'XLM', price: opts.poolPrice, timestamp: BigInt(NOW - 40) }, { symbol: 'PUSDC', price: 10_000_000n, timestamp: BigInt(NOW - 70) }], NOW);
  const cover = judgeBoardCover({ queuedPct: opts.queued });
  const debt = judgeDebt({ record: { ledger: FIXTURE_LEDGER - 300, value: 0n, complete: true }, latest: FIXTURE_LEDGER, threshold: 10n ** 15n });
  const divergence = judgeDivergence({ symbol: 'XLM', poolPrice: opts.poolPrice, poolDecimals: 7, referencePrice: opts.referencePrice, referenceDecimals: 7, room: 1_000n });
  return {
    id,
    label: id === 'stack1' ? 'Stack 1' : 'Stack 2',
    ...(id === 'stack2' ? { run: 6 } : {}),
    conditions: [price, cover, debt, divergence.condition],
    ...(divergence.reflector !== undefined ? { reflector: { feed: "Reflector's testnet Stellar DEX price feed (contract CREFLECTOR), asset XLM", ...divergence.reflector } } : {}),
  };
}

/** The exits the node still holds, as the board's own builder words them, with the labels `knownWallets` gives to our wallets. */
function exits(): BoardReport['exits'] {
  const known = knownWallets({
    replay: record,
    checkWallets: [{ stack: 'stack1', wallet: CHECK.stack1 }, { stack: 'stack2', run: 5, wallet: CHECK.stack2 }],
    probeWallet: PROBE,
  });
  const stackOfPolicy = new Map<string, 'stack1' | 'stack2'>([[POLICY.stack1, 'stack1'], [POLICY.stack2, 'stack2']]);
  const event = (policy: string, wallet: string, ledger: number, reason: number, hash: string | undefined): ParsedEvent => ({ kind: 'exit', policy, wallet, rule: 1, ledger, txHash: hash, reason });
  const events = [
    event(POLICY.stack2, addressOf('W2'), 6_339_900, 3, 'a'.repeat(64)),
    event(POLICY.stack2, addressOf('W'), 6_339_899, 3, 'b'.repeat(64)),
    event(POLICY.stack2, addressOf('W3'), 6_339_500, 2, 'c'.repeat(64)),
    event(POLICY.stack2, CHECK.stack2, 6_339_000, 2, 'd'.repeat(64)),
    event(POLICY.stack1, CHECK.stack1, 6_338_000, 3, 'e'.repeat(64)),
    event(POLICY.stack1, PROBE, 6_337_000, 6, 'f'.repeat(64)),
    event(POLICY.stack1, OTHER, 6_336_000, 7, '1'.repeat(64)),
    event(POLICY.stack1, addressOf('U'), 6_335_000, 3, undefined),
  ];
  const hashes = (h: string): string | undefined => events.find((e) => e.txHash === h)?.txHash;
  const senders = new Map<string, string | undefined>([[hashes('a'.repeat(64)) as string, BOT_SOURCE], [hashes('b'.repeat(64)) as string, OTHER], [hashes('c'.repeat(64)) as string, BOT_SOURCE], [hashes('d'.repeat(64)) as string, BOT_SOURCE], [hashes('e'.repeat(64)) as string, BOT_SOURCE], [hashes('f'.repeat(64)) as string, OTHER]]);
  const items = exitsFrom(events, stackOfPolicy, senders, new Set([BOT_SOURCE]), new Map(known.map((k) => [k.address, k.label])));
  // the sentence form readBoard writes for the list (copied from it)
  return { items, text: 'Exits in the last 7 days that this node still holds, newest first.' };
}

export function boardFixture(): BoardReport {
  return {
    ledger: FIXTURE_LEDGER,
    stacks: [
      stackReport('stack1', { queued: 0n, poolPrice: 1_620_000n, referencePrice: 1_618_000n }),
      stackReport('stack2', { queued: 3_000_000n, poolPrice: 1_700_000n, referencePrice: 1_620_000n }),
    ],
    // copied from readBoard
    bot: { state: 'ok', text: `Exit bot: it last looked ${ledgersText(7)} ago (it records a look about every 5 minutes; more than 120 ledgers would mean it is not running).` },
    exits: exits(),
    armed: { wallets: 4, text: '4 wallets armed in the last 7 days (counted from the arming events the node still holds; some may have disarmed or exited since).' },
    problems: [],
  };
}

/** The health route's items, in the forms readHealth writes them (copied from it). */
export function healthFixture(): { ledger: number; items: { name: string; status: string; text: string; ledgersAgo?: number }[] } {
  return {
    ledger: FIXTURE_LEDGER,
    items: [
      { name: 'bot', status: 'ok', text: `Exit bot: last seen ${ledgersText(7)} ago`, ledgersAgo: 7 },
      { name: 'keeper', status: 'ok', text: `Keeper: every reserve looked at within ${ledgersText(1_204)}`, ledgersAgo: 1_204 },
      { name: 'market', status: 'ok', text: 'Practice price: 0.5% from the real price (nothing keeps it there; it moves on its own)' },
      { name: 'deployer', status: 'ok', text: 'Wallet creation: deployer account intact' },
      { name: 'cover', status: 'ok', text: 'Second cover (Stack 2): in place' },
    ],
  };
}

export const FIXTURE_PRICE_TEXT = boardPriceText(1_620_000n, 7);
