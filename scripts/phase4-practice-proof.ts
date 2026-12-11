// Round 4.3 live proof of the practice routes, against a running site (`next start` on this machine) and the public testnet. It uses a fresh
// smart wallet of ours (a throwaway software passkey held in memory only), and calls the three routes the way a visitor's page does:
//   drip (lumens, practice USDC), refusals of the drip, jump, refusals, the alarm turning on, the exit landing, restore, refusals.
// It prints addresses and transaction hashes only. The two practice keys are not read here: they are variables of the site process.
// Usage: BASE=http://127.0.0.1:3917 SECRETS_DIR=/root/astro-secrets LOG=<evidence file> node scripts/phase4-practice-proof.ts
import { appendFileSync } from 'node:fs';
import { Asset, Operation, scValToNative } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, PRACTICE_LIMITS, UserError, addr, deployerKeypair, positionOf, readContextFor, readExits, readMoveFacts, readTransfers, u32 } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { deployWallet, preparePayment, prepareArming, readRule } from '@astro/wallet';
import type { PoolEnv, PoolRead } from '@astro/wallet';
import { Throwaway } from '@astro/wallet/throwaway';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import { tokenBalance } from './lib/blend.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const base = process.env.BASE ?? 'http://127.0.0.1:3917';
const logFile = process.env.LOG;
const out = (line: string): void => {
  say(line);
  if (logFile) appendFileSync(logFile, `${line}\n`);
};

interface Answer {
  status: number;
  body: { ok: boolean; what: string; hash?: string; ledger?: number; limit?: string; freeInLedgers?: number; pending?: boolean };
}
async function post(path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, { method: 'POST', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: (await response.json()) as Answer['body'] };
}
const show = (name: string, a: Answer): void => out(`  ${name}: HTTP ${a.status} ok=${a.body.ok}${a.body.limit ? ` limit=${a.body.limit}` : ''}${a.body.freeInLedgers !== undefined ? ` freeInLedgers=${a.body.freeInLedgers}` : ''}${a.body.hash ? ` tx=${a.body.hash}` : ''}\n      "${a.body.what}"`);
const expect = (name: string, a: Answer, status: number, limit?: string): void => {
  show(name, a);
  if (a.status !== status || (limit !== undefined && a.body.limit !== limit)) throw new UserError(`${name}: expected HTTP ${status}${limit ? ` with limit ${limit}` : ''}, got ${a.status} (${a.body.limit ?? 'no limit'}).`);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** ONLY=perwallet: the per-wallet limit, live. A fresh wallet gets lumens, spends them down, gets them again, spends them down, and is refused the third time. */
async function perWallet(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const xlm = Asset.native().contractId(network.passphrase);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(newSoftPasskey()));
  const wallet = made.wallet;
  out(`  wallet ${wallet.address}`);
  const spend = async (stroops: bigint): Promise<void> => {
    const call = await preparePayment({ chain, payer, xlm } as never, wallet, DEPLOYER_ADDRESS, stroops);
    const done = await call.confirm();
    out(`  the wallet paid ${Number(stroops) / 1e7} lumens away, tx ${done.hash}`);
  };
  const lumens = async (): Promise<number> => Number(await tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet.address)) / 1e7;
  expect('gift 1', await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack1' }), 200);
  await spend(60n * UNIT);
  out(`  lumens now ${await lumens()}`);
  expect('gift 2', await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack1' }), 200);
  await spend(100n * UNIT);
  out(`  lumens now ${await lumens()} (below the 50 limit again)`);
  expect('gift 3 (the wallet is low again, but this is the third in a day)', await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack1' }), 429, 'per wallet');
}

async function main(): Promise<void> {
  if (process.env.ONLY === 'perwallet') return perWallet();
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practiceControls) throw new UserError('The deployment record has no practice accounts.');
  const config = buildAppConfig(manifest, { commit: 'practice proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const one = stacks.find((s) => s.id === 'stack1') as StackConfig;
  const policy = one.policy as string;
  const pool = one.pool as string;
  const xlmAsset = one.assets['XLM'] as string;
  const pusdc = stacks.find((s) => s.id === 'stack2')?.assets['PUSDC'] as string;
  const xlm = Asset.native().contractId(network.passphrase);
  const jumper = manifest.practiceControls.jumper;
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  const env: PoolEnv = { chain, payer, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const readEnv: PoolRead = { chain, stack: one, stacks, viewer: DEPLOYER_ADDRESS };
  const lumens = (account: string): Promise<bigint> => tokenBalance(chain, DEPLOYER_ADDRESS, xlm, account);
  const supply = async (account: string): Promise<bigint> => (await positionOf(readContextFor(chain, one, DEPLOYER_ADDRESS), pool, account, xlmAsset)).value;

  step('A fresh smart wallet of ours (software passkey, in memory only)');
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(newSoftPasskey()));
  const wallet = made.wallet;
  out(`  wallet ${wallet.address}`);
  out(`  lumens ${Number(await lumens(wallet.address)) / 1e7}, practice USDC ${Number(await tokenBalance(chain, DEPLOYER_ADDRESS, pusdc, wallet.address)) / 1e7}`);

  step('Drip: refusals first (input, not our wallet), then lumens (Stack 1) and practice USDC (Stack 2)');
  expect('drip to a classic account', await post('/api/practice/drip', { wallet: jumper, stack: 'stack1' }), 400, 'input');
  expect('drip to a contract that is not our wallet (the pool)', await post('/api/practice/drip', { wallet: pool, stack: 'stack1' }), 422, 'wallet');
  expect('drip without a stack', await post('/api/practice/drip', { wallet: wallet.address }), 400, 'input');
  const d1 = await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack1' });
  expect('drip lumens', d1, 200);
  expect('drip lumens again (balance is no longer low)', await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack1' }), 409, 'balance');
  const d2 = await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack2' });
  expect('drip practice USDC', d2, 200);
  expect('drip practice USDC again', await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack2' }), 409, 'balance');
  out(`  now lumens ${Number(await lumens(wallet.address)) / 1e7}, practice USDC ${Number(await tokenBalance(chain, DEPLOYER_ADDRESS, pusdc, wallet.address)) / 1e7}`);

  step('Arm the wallet on Stack 1 with 90 lumens (the exit rule)');
  const prepared = await prepareArming(env, wallet, { symbol: 'XLM', amount: 90n * UNIT, level: 0 });
  const armed = await prepared.prepared.confirm();
  const found = await readRule(readEnv, wallet.address);
  if (!found) throw new UserError('no exit rule after arming');
  out(`  rule ${found.rule}, armed in ledger ${armed.ledger}, tx ${armed.hash}; supplied ${Number(await supply(wallet.address)) / 1e7}`);
  const alarmNow = async (): Promise<{ value: number; ledger: number }> => {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract: policy, function: 'alarm', args: [addr(wallet.address), u32(found.rule)] }));
    if (!('result' in sim) || !sim.result) throw new UserError('alarm returned nothing');
    return { value: Number(scValToNative(sim.result.retval)), ledger: sim.latestLedger };
  };

  step('Restore before any move, then the move');
  expect('restore while not moved', await post('/api/practice/restore'), 409, 'not moved');
  const before = await readMoveFacts(chain, one, jumper);
  out(`  state before: moved=${before.moved} price=${before.price} reference=${before.reference}`);
  const j = await post('/api/practice/jump');
  expect('jump', j, 200);
  const jumpLedger = j.body.ledger as number;
  // how far the node's event listing trails: the first moment the jump's own transfer event can be read, in ledgers after the jump landed
  const lagStart = Date.now();
  for (;;) {
    const listed = await readTransfers(chain, one.assets['QUSD'] as string, { from: jumper }, jumpLedger - 1).catch(() => []);
    if (listed.some((e) => e.ledger === jumpLedger)) {
      out(`  event listing: the jump's event was readable ${((Date.now() - lagStart) / 1000).toFixed(1)} s after the jump call returned, at ledger ${await chain.latestLedger()} (jump ledger ${jumpLedger})`);
      break;
    }
    if (Date.now() - lagStart > 60_000) {
      out('  event listing: the jump event was still not readable after 60 s');
      break;
    }
    await sleep(500);
  }
  expect('second jump at once', await post('/api/practice/jump'), 409, 'already moved');
  const early = await post('/api/practice/restore');
  expect('restore at once', early, 409, 'after a move');

  step('Watch the alarm and the exit (the site\'s own bot on Railway may exit first, or a local sender)');
  let alarmAt: number | undefined;
  let exitAt: number | undefined;
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && exitAt === undefined) {
    const a = await alarmNow().catch(() => undefined);
    if (a && a.value !== 0 && alarmAt === undefined) {
      alarmAt = a.ledger;
      out(`  alarm ${a.value} first seen at ledger ${a.ledger} (${a.ledger - jumpLedger} after the move)`);
    }
    const exits = await readExits(chain, policy, wallet.address, jumpLedger).catch(() => []);
    if (exits.length > 0) {
      exitAt = (exits[0] as { ledger: number }).ledger;
      out(`  exit event in ledger ${exitAt} (${exitAt - jumpLedger} after the move); supply now ${Number(await supply(wallet.address)) / 1e7}`);
    }
    await sleep(1000);
  }
  if (exitAt === undefined) out('  NO exit seen within 240 seconds (a failure of the proof unless the alarm never came)');

  step(`Restore ${PRACTICE_LIMITS.restoreAfter} ledgers after the move, then a move right after`);
  for (;;) {
    const facts = await readMoveFacts(chain, one, jumper);
    if (facts.latest - jumpLedger >= PRACTICE_LIMITS.restoreAfter) break;
    await sleep(2000);
  }
  const r = await post('/api/practice/restore');
  expect('restore', r, 200);
  expect('jump right after the restore', await post('/api/practice/jump'), 409, 'after a restore');
  const after = await readMoveFacts(chain, one, jumper);
  out(`  state after: moved=${after.moved} price=${after.price} reference=${after.reference}`);
  out(`SUMMARY wallet ${wallet.address} rule ${found.rule}; jump ${j.body.hash} ledger ${jumpLedger}; alarm first seen ${alarmAt ?? 'never'}; exit ledger ${exitAt ?? 'none'}; restore ${r.body.hash} ledger ${r.body.ledger}; drip tx ${d1.body.hash} and ${d2.body.hash}`);
}

run(main);
