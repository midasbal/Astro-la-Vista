// Round 4.7 live proof of the second cover, against a running site (`next start` on 127.0.0.1, with COVER2_SECRET, DISPENSER_SECRET and
// JUMPER_SECRET in its environment) and the public testnet. It uses a fresh smart wallet of ours (a throwaway software passkey held in
// memory only) armed on run 4 of Stack 2, and calls the routes the way a visitor's page does. The Railway bot is the stranger that exits it.
//   1. drip practice USDC, arm on run 4 (supply 100 PUSDC)
//   2. refusals: replace while not pulled
//   3. pull; refusals at once (pull again, replace); the alarm turns on; the bot's exit lands (ledgers read from the chain)
//   4. replace after M ledgers; a pull right after is refused; disarm the wallet
//   5. a second pull, left standing: arming is refused in words while alarm 2 is on; the stuck-queue guard waits, then puts it back after H
// It prints addresses, ledgers and transaction hashes only. COVER2_SECRET reaches this process only as an environment variable (for step 5,
// the guard) and is never printed. Usage: BASE=http://127.0.0.1:3947 SECRETS_DIR=/root/astro-secrets COVER2_SECRET=... LOG=<file> node scripts/phase47-cover-proof.ts
import { appendFileSync } from 'node:fs';
import { Asset, Operation, scValToNative } from '@stellar/stellar-sdk';
import { COVER_LIMITS, DEPLOYER_ADDRESS, UserError, addr, coverTargetOf, deployerKeypair, readCoverFacts, readExits, u32 } from '@astro/chain';
import type { StackConfig, TxSource } from '@astro/chain';
import { coverGuardFor } from '@astro/sender';
import { deployWallet, prepareArming, prepareDisarm, readRule } from '@astro/wallet';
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
const base = process.env.BASE ?? 'http://127.0.0.1:3947';
const logFile = process.env.LOG;
const out = (line: string): void => {
  say(line);
  if (logFile) appendFileSync(logFile, `${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Answer {
  status: number;
  body: { ok: boolean; what: string; hash?: string; ledger?: number; limit?: string; freeInLedgers?: number };
}
async function post(path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, { method: 'POST', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: (await response.json()) as Answer['body'] };
}
const show = (name: string, a: Answer): void => out(`  ${name}: HTTP ${a.status} ok=${a.body.ok}${a.body.limit ? ` limit=${a.body.limit}` : ''}${a.body.freeInLedgers !== undefined ? ` freeInLedgers=${a.body.freeInLedgers}` : ''}${a.body.ledger !== undefined ? ` ledger=${a.body.ledger}` : ''}${a.body.hash ? ` tx=${a.body.hash}` : ''}\n    "${a.body.what}"`);
const expect = (name: string, a: Answer, status: number, limit?: string): void => {
  show(name, a);
  if (a.status !== status || (limit !== undefined && a.body.limit !== limit)) throw new UserError(`${name}: expected HTTP ${status}${limit ? ` with limit ${limit}` : ''}, got ${a.status} (${a.body.limit ?? 'no limit'}).`);
};

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practiceControls?.cover2) throw new UserError('The deployment record has no second cover.');
  const config = buildAppConfig(manifest, { commit: 'cover proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const two = stacks.find((s) => s.id === 'stack2') as StackConfig;
  const policy = two.policy as string;
  const target = coverTargetOf(two as { backstop: string; pool?: string }, manifest.practiceControls.cover2);
  if (target === undefined) throw new UserError('Stack 2 has no default pool.');
  const xlm = Asset.native().contractId(network.passphrase);
  const pusdc = two.assets['PUSDC'] as string;
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const payer: TxSource = await Throwaway.open(storage, chain, xlm);
  const env: PoolEnv = { chain, payer, stack: two, stacks, viewer: DEPLOYER_ADDRESS };
  const readEnv: PoolRead = { chain, stack: two, stacks, viewer: DEPLOYER_ADDRESS };
  const facts = () => readCoverFacts(chain, target);

  step('A fresh smart wallet of ours (software passkey, in memory only), practice USDC, armed on run 4');
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(newSoftPasskey()));
  const wallet = made.wallet;
  out(`  wallet ${wallet.address}`);
  const d = await post('/api/practice/drip', { wallet: wallet.address, stack: 'stack2' });
  expect('drip practice USDC', d, 200);
  out(`  practice USDC ${Number(await tokenBalance(chain, DEPLOYER_ADDRESS, pusdc, wallet.address)) / 1e7}`);
  const armed = await (await prepareArming(env, wallet, { symbol: 'PUSDC', amount: 100n * UNIT, level: 0 })).prepared.confirm();
  const found = await readRule(readEnv, wallet.address);
  if (!found) throw new UserError('no exit rule after arming');
  out(`  rule ${found.rule}, armed in ledger ${armed.ledger}, tx ${armed.hash}, alarm ${found.alarm}`);
  const alarmNow = async (): Promise<{ value: number; ledger: number }> => {
    const sim = await chain.simulateDirect(Operation.invokeContractFunction({ contract: policy, function: 'alarm', args: [addr(wallet.address), u32(found.rule)] }));
    if (!('result' in sim) || !sim.result) throw new UserError('alarm returned nothing');
    return { value: Number(scValToNative(sim.result.retval)), ledger: sim.latestLedger };
  };
  const state = async (label: string): Promise<void> => {
    const f = await facts();
    out(`  ${label}: ledger ${f.latest}, queued ${f.queued} of cover2's ${f.queued + f.available} shares, queued share ${Number(f.queuedPct) / 1e5} percent, last change ledger ${f.lastChange}`);
  };
  await state('state before');

  step('Replace before any pull, then the pull');
  expect('replace while not pulled', await post('/api/practice/replace'), 409, 'not pulled');
  const p1 = await post('/api/practice/pull');
  expect('pull', p1, 200);
  const pullLedger = p1.body.ledger as number;
  await state('after the pull');
  expect('second pull at once', await post('/api/practice/pull'), 409, 'already pulled');
  expect('replace at once', await post('/api/practice/replace'), 409, 'after a pull');

  step("Watch the alarm and the exit (the Railway bot is the stranger that exits the wallet)");
  let alarmAt: number | undefined;
  let exitAt: number | undefined;
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && exitAt === undefined) {
    const a = await alarmNow().catch(() => undefined);
    if (a && a.value !== 0 && alarmAt === undefined) {
      alarmAt = a.ledger;
      out(`  alarm ${a.value} first seen at ledger ${a.ledger} (${a.ledger - pullLedger} after the pull)`);
    }
    const exits = await readExits(chain, policy, wallet.address, pullLedger).catch(() => []);
    if (exits.length > 0) {
      exitAt = (exits[0] as { ledger: number }).ledger;
      out(`  exit event in ledger ${exitAt} (${exitAt - pullLedger} after the pull), reason code ${(exits[0] as { reason: number }).reason}`);
    }
    await sleep(1000);
  }
  if (exitAt === undefined) out('  NO exit seen within 240 seconds (a failure of the proof)');

  step(`Replace ${COVER_LIMITS.replaceAfter} ledgers after the pull, then a pull right after`);
  for (;;) {
    if ((await chain.latestLedger()) - pullLedger >= COVER_LIMITS.replaceAfter) break;
    await sleep(2000);
  }
  const r = await post('/api/practice/replace');
  expect('replace', r, 200);
  await state('after the replace');
  expect('pull right after the replace', await post('/api/practice/pull'), 409, 'after a replace');
  const quiet = await alarmNow();
  out(`  alarm of the wallet after the replace: ${quiet.value} (ledger ${quiet.ledger})`);

  step('Disarm the wallet, then wait for the pull to be allowed again');
  const off = await prepareDisarm(env, wallet);
  const disarmed = await off.prepared.confirm();
  out(`  disarmed rule ${off.rule}: tx ${disarmed.hash}, ledger ${disarmed.ledger}`);
  const replaceLedger = r.body.ledger as number;
  for (;;) {
    if ((await chain.latestLedger()) - replaceLedger >= COVER_LIMITS.pullAfter + 1) break;
    await sleep(2000);
  }
  const p2 = await post('/api/practice/pull');
  expect('second pull (left standing)', p2, 200);
  const pull2 = p2.body.ledger as number;
  await state('second queue standing');

  step('Arming while alarm 2 is on is refused in words (simulation only, nothing signed)');
  const sent = { count: 0 };
  const watched: TxSource = { publicKey: () => payer.publicKey(), sign: async () => { sent.count += 1; throw new Error('a transaction was about to be signed in a simulation-only step'); } } as TxSource;
  let refusal = '';
  for (let tries = 0; tries < 20 && refusal === ''; tries++) {
    try {
      await prepareArming({ ...env, payer: watched }, wallet, { symbol: 'PUSDC', amount: 10n * UNIT, level: 0 }, { observe: false });
      await sleep(3000);
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
  }
  out(`  refusal text: ${refusal || 'NONE (arming was not refused)'}`);
  out(`  nothing signed: ${sent.count === 0}`);

  step(`The stuck-queue guard: a queue stands; nothing is sent before ${COVER_LIMITS.maxStanding} ledgers, then it is put back`);
  const key = process.env.COVER2_SECRET;
  if (!key) throw new UserError('COVER2_SECRET is not set for this process.');
  const app = { stacks: [{ id: 'stack2', backstop: two.backstop, ...(two.pool ? { pool: two.pool } : {}) }], practiceControls: { cover2: manifest.practiceControls.cover2 } };
  const guard = coverGuardFor(app as never, chain, { COVER2_SECRET: key }, (reason, extra) => out(`  guard: ${reason}${extra?.ledger !== undefined ? ` (ledger ${extra.ledger})` : ''}${extra?.hash ? ` tx=${extra.hash}` : ''}`), (reason) => out(`  guard warning: ${reason}`));
  if (guard === undefined) throw new UserError('The guard could not be made (key does not match the second cover).');
  const early = await guard.tick();
  out(`  guard tick at ledger ${await chain.latestLedger()} (${(await chain.latestLedger()) - pull2} after the pull): ${early}`);
  let late = early;
  while ((await chain.latestLedger()) - pull2 <= COVER_LIMITS.maxStanding) await sleep(5000);
  out(`  ledger ${await chain.latestLedger()} (${(await chain.latestLedger()) - pull2} after the pull, limit ${COVER_LIMITS.maxStanding})`);
  late = await guard.tick();
  out(`  guard tick after H: ${late}`);
  await state('after the guard');
  out(`SUMMARY wallet ${wallet.address} rule ${found.rule} armed ${armed.hash}; pull ${p1.body.hash} ledger ${pullLedger}; alarm first seen ${alarmAt ?? 'never'}; exit ledger ${exitAt ?? 'none'}; replace ${r.body.hash} ledger ${replaceLedger}; disarm ${disarmed.hash}; second pull ${p2.body.hash} ledger ${pull2}; guard ${early} then ${late}`);
}

run(main);
