// Funds the public deterministic wallet deployer once with friendbot (it must exist as an account to authorize deployments).
// It holds only testnet lumens and does nothing else. Safe to run again: an account that exists is left alone.
// Also reports what friendbot's real answer allows a browser to read (the cross-origin header), because the browser's throwaway
// account is funded the same way.
//
// Usage: node scripts/fund-deployer.ts
import { DEPLOYER_ADDRESS } from '@astro/chain';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say } from './lib/log.ts';

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  say(`public deployer ${DEPLOYER_ADDRESS}`);
  const before = await chain.xlmBalance(DEPLOYER_ADDRESS);
  if (before !== undefined) {
    say(`already funded: ${before} XLM. Nothing to do.`);
    return;
  }
  const response = await fetch(`${network.friendbotUrl}?addr=${encodeURIComponent(DEPLOYER_ADDRESS)}`, { headers: { Origin: 'https://astro-la-vista.vercel.app' } });
  const body = (await response.json().catch(() => ({}))) as { hash?: string; successful?: boolean; status?: number; detail?: string };
  say(`friendbot answered ${response.status}; successful=${String(body.successful)} hash=${body.hash ?? 'none'}`);
  say(`access-control-allow-origin: ${response.headers.get('access-control-allow-origin') ?? '(none)'}`);
  say(`content-type: ${response.headers.get('content-type') ?? '(none)'}`);
  if (!response.ok) say(`detail: ${body.detail ?? 'none'}`);
  const after = await chain.xlmBalance(DEPLOYER_ADDRESS);
  say(`balance now: ${after ?? 'no account'} XLM`);
}

if (import.meta.main) run(main);
