import { Chain, coverTargetOf, readHealth, rpcUrlsFrom, testnetNetwork } from '@astro/chain';
import type { HealthItem, HealthReport, StackConfig } from '@astro/chain';
import { appConfig } from '../../../lib/config';

// What the chain says about our own services: the exit bot, the keeper, the practice market. The same code answers scripts/check-live.ts.
// No key, no secret, read only. A read that fails is "unknown" in the answer, never "healthy". Cached for a few seconds, so a crowd
// of visitors makes one set of reads, not many.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const FRESH_MS = 10_000;
let cached: { at: number; report: HealthReport } | undefined;

export async function GET(): Promise<Response> {
  const now = Date.now();
  if (cached === undefined || now - cached.at > FRESH_MS) {
    const chain = new Chain(testnetNetwork(rpcUrlsFrom(process.env)), { log: () => undefined });
    // readHealth turns every failed read into "unknown"; it does not throw
    const stacks = appConfig.stacks as unknown as StackConfig[];
    const two = stacks.find((s) => s.id === 'stack2');
    const cover2 = appConfig.practiceControls?.cover2;
    const cover = two !== undefined && cover2 !== undefined ? coverTargetOf(two, cover2) : undefined;
    const controls = appConfig.practiceControls;
    const practice = controls?.trader !== undefined ? { trader: controls.trader, jumper: controls.jumper } : undefined;
    const report = await readHealth(chain, stacks, { ...(cover !== undefined ? { cover } : {}), ...(practice !== undefined ? { practice } : {}) }).catch((): HealthReport => ({ items: ([...['bot', 'keeper', 'market', 'deployer'], ...(cover !== undefined ? ['cover'] : [])] as HealthItem['name'][]).map((name) => ({ name, status: 'unknown' as const, text: 'unknown: the network could not be read' })) }));
    cached = { at: now, report };
  }
  return new Response(JSON.stringify({ ...cached.report, readAt: new Date(cached.at).toISOString() }), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=20', 'X-Content-Type-Options': 'nosniff' },
  });
}
