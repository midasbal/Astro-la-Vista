import { Chain, knownWallets, readBoard, rpcUrlsFrom, testnetNetwork } from '@astro/chain';
import { isPublicReplay } from '@astro/chain/replay';
import type { BoardReport, StackConfig } from '@astro/chain';
import { appConfig } from '../../../lib/config';
import published from '../../../replay/published.json';

// The live board (the /live page; the landing's live strip and the footer's live line read it too): pool-wide alarm conditions per stack, the independent feed's price, the bot's last look and its recent
// exits, all read from the chain. No key, no wallet of a visitor, read only. A read that fails is "unknown" in the answer, never a guess.
// Kept for 20 seconds per server instance, so a crowd of visitors makes one set of reads, not many.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const FRESH_MS = 20_000;
let cached: { at: number; report: BoardReport } | undefined;
let inflight: Promise<BoardReport> | undefined;

async function read(): Promise<BoardReport> {
  const chain = new Chain(testnetNetwork(rpcUrlsFrom(process.env)), { log: () => undefined });
  const stacks = appConfig.stacks as unknown as StackConfig[];
  // whose wallet an exit was: read from the committed configuration and the published replay, never from a list written by hand
  const record: unknown = published;
  const known = knownWallets({ ...(isPublicReplay(record) ? { replay: record } : {}), checkWallets: appConfig.checkWallets ?? [], ...(appConfig.probeWallet !== undefined ? { probeWallet: appConfig.probeWallet } : {}) });
  return readBoard(chain, stacks, { checkWallets: appConfig.checkWallets ?? [], botSources: appConfig.botSources ?? [], known }).catch(
    (error: unknown): BoardReport => ({ stacks: [], bot: { state: 'unknown', text: 'Exit bot: could not be read, the board did not come back. It may read on the next refresh.' }, problems: [error instanceof Error ? (error.message.split('\n')[0] ?? 'unknown error') : 'unknown error'] }),
  );
}

export async function GET(): Promise<Response> {
  const now = Date.now();
  if (cached === undefined || now - cached.at > FRESH_MS) {
    // one read at a time per instance: visitors who arrive while it runs wait for the same answer
    inflight ??= read().finally(() => {
      inflight = undefined;
    });
    cached = { at: now, report: await inflight };
  }
  return new Response(JSON.stringify({ ...cached.report, readAt: new Date(cached.at).toISOString() }), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, s-maxage=20, stale-while-revalidate=40', 'X-Content-Type-Options': 'nosniff' },
  });
}
