// Sets up the practice stack on testnet from an empty funded operator account: practice assets, the
// practice market, the price adapter (the bytecode of the live mainnet pool's adapter), a pool from
// Blend's own factory with c = l = 0.90 reserves whose oracle is that adapter, the pool admin's own cover
// in Blend's real backstop, and one wallet, supplied and armed through the batch helper, reading alarm 0.
// A pool cannot change its oracle, so a pool whose oracle is not the current adapter is left alone and a
// new one is made. Every step checks what already exists, so running it again changes nothing.
import { createHash } from 'node:crypto';
import { Asset, Keypair, Operation, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { loadAccounts } from './lib/accounts.ts';
import { addReserve, backstopShares, positions, readReserves, request, REQUEST, specOfContract, submitArgs, tokenBalance } from './lib/blend.ts';
import { Chain, SimulationError, addr, bool, i128, sleep, sym, u32, u64, vec } from './lib/chain.ts';
import { KNOWN, PRACTICE, loadNetwork } from './lib/config.ts';
import { ensureAssetContract, ensureContract, ensureWasm } from './lib/deploy.ts';
import { deployContracts } from './deploy-contracts.ts';
import { FaucetUnavailable, requestFaucetAllocation } from './lib/faucet.ts';
import { loadSecretJson, saveSecretJson } from './lib/keys.ts';
import { UserError, run, say, step, waitFor } from './lib/log.ts';
import { emptyManifest, readManifest, writeManifest } from './lib/manifest.ts';
import type { Manifest, PracticeRecord } from './lib/manifest.ts';
import { SoftWallet, newSoftPasskey } from './lib/wallet.ts';
import type { SoftPasskey } from './lib/wallet.ts';

const UNIT = 10_000_000n;
/** The market starts one unit deep: one practice token against one quote token. */
const MARKET_SEED = 1n * UNIT;
const WALLET_SUPPLY = 100n * UNIT;
const ASSET_CODES = ['PRAC', 'QUSD', 'TBTC', 'TETH', 'TSOL', 'TADA', 'TLNK', 'TUSD'] as const;

const stellarAsset = (id: string): xdr.ScVal => vec([sym('Stellar'), addr(id)]);
const otherAsset = (symbol: string): xdr.ScVal => vec([sym('Other'), sym(symbol)]);
const mentions = (value: unknown, text: string): boolean => JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).includes(text);

const SCALE14 = 100_000_000_000_000n;

function isqrt(value: bigint): bigint {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

/** The swap that moves a constant-product market from its balances to a price (14 decimals): which side to sell and how much. */
export function swapToPrice(token: bigint, quote: bigint, target: bigint): { sellQuote: boolean; amount: bigint } {
  const k = token * quote;
  const quoteAfter = isqrt((k * target) / SCALE14);
  if (quoteAfter > quote) return { sellQuote: true, amount: quoteAfter - quote };
  const tokenAfter = isqrt((k * SCALE14) / target);
  return { sellQuote: false, amount: tokenAfter - token };
}

/** How far apart two prices are, in percent of the second. */
export const percentApart = (a: bigint, b: bigint): bigint => ((a > b ? a - b : b - a) * 100n) / b;

async function hasTrustline(chain: Chain, account: Keypair, asset: Asset): Promise<boolean> {
  const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: account.xdrAccountId(), asset: asset.toTrustLineXDRObject() }));
  return (await chain.entry(key)) !== undefined;
}

async function main(): Promise<void> {
  const chain = new Chain(loadNetwork());
  const accounts = await loadAccounts(chain);
  const { operator, poolAdmin, trader, feePayer } = accounts;
  const dir = chain.network.secretsDir;
  const viewer = operator.publicKey();
  let manifest: Manifest = readManifest(undefined, chain.network.passphrase) ?? emptyManifest(chain.network.passphrase);
  let changed = false;
  const persist = (): void => {
    changed = writeManifest(manifest) || changed;
  };
  const incomplete: string[] = [];

  step('Contracts (exit policy, practice market)');
  manifest = (await deployContracts(chain, manifest)).manifest;
  persist();
  const policy = manifest.contracts.exitPolicy?.id as string;
  const market = manifest.contracts.practiceMarket?.id as string;

  step('Practice assets');
  const assets: Record<string, string> = {};
  for (const code of ASSET_CODES) {
    const ensured = await ensureAssetContract(chain, operator, new Asset(code, operator.publicKey()));
    assets[code] = ensured.id;
    if (ensured.deployed) say(`  ${code} deployed`);
  }
  const xlm = Asset.native().contractId(chain.network.passphrase);
  for (const code of ['PRAC', 'QUSD'] as const) {
    const asset = new Asset(code, operator.publicKey());
    if (!(await hasTrustline(chain, trader, asset))) {
      await chain.sendClassic(trader, [Operation.changeTrust({ asset })], `trustline ${code}`);
      say(`  trader trustline for ${code}`);
    }
  }
  if ((await tokenBalance(chain, viewer, assets['QUSD'] as string, trader.publicKey())) < 100n * UNIT) {
    await chain.invoke(operator, assets['QUSD'] as string, 'mint', [addr(trader.publicKey()), i128(1000n * UNIT)], { label: 'mint 1000 QUSD to the trader' });
  }

  step('Practice market');
  const isOpen = async (): Promise<boolean> => {
    try {
      await chain.simulate(viewer, Operation.invokeContractFunction({ contract: market, function: 'open', args: [] }));
      return false;
    } catch (error) {
      if (error instanceof SimulationError && error.codes.includes(2)) return true;
      return false;
    }
  };
  if (await isOpen()) say('  already open');
  else {
    for (const code of ['PRAC', 'QUSD'] as const) {
      if ((await tokenBalance(chain, viewer, assets[code] as string, market)) < MARKET_SEED) {
        await chain.invoke(operator, assets[code] as string, 'mint', [addr(market), i128(MARKET_SEED)], { label: `seed market with ${code}` });
      }
    }
    await chain.invoke(operator, market, 'open', [], { label: 'open market (1 PRAC = 1 QUSD)' });
  }

  step("The price adapter (the live mainnet pool's adapter bytecode, read only)");
  const mainnet = new rpc.Server(chain.network.mainnetRpcUrl);
  const adapterWasm = Buffer.from(await mainnet.getContractWasmByContractId(KNOWN.mainnetAdapter));
  const adapterCode = await ensureWasm(chain, poolAdmin, adapterWasm, 'price adapter');
  const adapterArgs = [addr(poolAdmin.publicKey()), otherAsset('USD'), u32(7), u64(PRACTICE.adapterMaxAgeSeconds)];
  const adapter = await ensureContract(chain, poolAdmin, 'oracle-adapter', adapterCode.hash, adapterArgs);
  say(`  ${adapter.id} ${adapter.deployed ? '(deployed)' : '(already there)'}, code ${adapterCode.hash.toString('hex')}`);
  const oracles = await chain.view<unknown>(viewer, adapter.id, 'oracles');
  for (const [name, id] of [['Reflector testnet feed', KNOWN.reflectorFeed], ['practice market', market]] as const) {
    if (!mentions(oracles, id)) await chain.invoke(poolAdmin, adapter.id, 'add_oracle', [addr(id)], { label: `adapter: add ${name}` });
  }
  // XLM is priced from our market too, so that it can sit where the independent reference feed says it is (alarm D
  // compares the two); the other reserves come from Reflector's testnet exchange feed.
  const priced: [string, string, string, number][] = [
    [assets['PRAC'] as string, market, 'PRAC', PRACTICE.maxDeviation['PRAC'] as number],
    [xlm, market, 'XLM', PRACTICE.maxDeviation['XLM'] as number],
    ...(['TBTC', 'TETH', 'TSOL', 'TADA', 'TLNK', 'TUSD'] as const).map((code): [string, string, string, number] => [
      assets[code] as string,
      KNOWN.reflectorFeed,
      PRACTICE.reflectorSymbols[code],
      PRACTICE.maxDeviation[PRACTICE.reflectorSymbols[code]] as number,
    ]),
  ];
  // the adapter reads a price when an asset is added, so the market needs a closed round first
  await waitFor('the practice market to close its first round', 150, async () => {
    try {
      const answer = await chain.view<unknown>(viewer, market, 'lastprice', [otherAsset('PRAC')]);
      return answer === null ? undefined : true;
    } catch {
      return undefined;
    }
  });
  const addPriced = async ([asset, oracle, symbol, maxDeviation]: [string, string, string, number]): Promise<void> => {
    const listed = await chain.view<unknown>(viewer, adapter.id, 'assets');
    if (!mentions(listed, asset)) await chain.invoke(poolAdmin, adapter.id, 'add_asset', [stellarAsset(asset), addr(oracle), otherAsset(symbol), u32(maxDeviation)], { label: `adapter: add ${symbol} (max deviation ${maxDeviation}%)`, quiet: true });
  };
  await addPriced(priced[0] as [string, string, string, number]);

  step('The practice market moves to the reference price, and the adapter is watched while it does');
  const reference = await chain.view<{ price: bigint }>(viewer, KNOWN.reflectorDexFeed, 'lastprice', [stellarAsset(xlm)]);
  const balances = async (): Promise<{ token: bigint; quote: bigint }> => ({
    token: await tokenBalance(chain, viewer, assets['PRAC'] as string, market),
    quote: await tokenBalance(chain, viewer, assets['QUSD'] as string, market),
  });
  const spot = async (): Promise<bigint> => {
    const { token, quote } = await balances();
    return (quote * SCALE14) / token;
  };
  const before = await spot();
  say(`  market price ${Number(before) / 1e14}, reference price of XLM on the testnet exchange ${Number(reference.price) / 1e14}`);
  if (percentApart(before, reference.price) > 3n) {
    await moveMarket(chain, { operator, trader, market, prac: assets['PRAC'] as string, qusd: assets['QUSD'] as string, adapter: adapter.id, viewer, target: reference.price, balances });
  } else say('  already within 3 percent of the reference');
  // after the jump the adapter answers again; only then can the other assets (priced from the market) be added
  await waitFor('the adapter to price PRAC again', 240, async () => ((await adapterPrice(chain, viewer, adapter.id, assets['PRAC'] as string)) === undefined ? undefined : true));
  for (const entry of priced.slice(1)) await addPriced(entry);
  say(`  adapter prices ${priced.length} assets`);

  step("Practice pool, from Blend's v2.1 factory");
  let pool = manifest.practice?.pool?.id;
  const previousPool = pool;
  const factorySpec = await specOfContract(chain, KNOWN.blendFactory);
  // a pool cannot change its oracle: one whose oracle is not the current adapter stays where it is, unused, and a new one is made
  const poolOracleIsCurrent = async (id: string): Promise<boolean> =>
    (await chain.view<boolean>(viewer, KNOWN.blendFactory, 'is_pool', [addr(id)])) && (await chain.view<{ oracle: string }>(viewer, id, 'get_config')).oracle === adapter.id;
  if (pool !== undefined && (await poolOracleIsCurrent(pool))) say(`  ${pool} (already there)`);
  else {
    if (pool !== undefined) say(`  the pool in the manifest (${pool}) uses another oracle; it stays as it is and a new pool is made`);
    const salt = createHash('sha256').update(`astro-la-vista/pool/${PRACTICE.poolName}/${adapter.id}`).digest();
    const args = factorySpec.funcArgsToScVals('deploy', {
      admin: poolAdmin.publicKey(),
      name: PRACTICE.poolName,
      salt,
      oracle: adapter.id,
      backstop_take_rate: 1_000_000,
      max_positions: 6,
      min_collateral: 10_000_000n,
    });
    const deployed = await chain.send(poolAdmin, Operation.invokeContractFunction({ contract: KNOWN.blendFactory, function: 'deploy', args }), { label: 'pool deployed by the factory' });
    pool = scValToNative(deployed.returnValue as xdr.ScVal) as string;
    say(`  ${pool}`);
  }
  const record: PracticeRecord = {
    operator: operator.publicKey(),
    poolAdmin: poolAdmin.publicKey(),
    trader: trader.publicKey(),
    feePayer: feePayer.publicKey(),
    assets: { ...assets, XLM: xlm },
    adapter: { id: adapter.id, wasmHash: adapterCode.hash.toString('hex'), sourceContract: KNOWN.mainnetAdapter },
    pool: manifest.practice?.pool?.id === pool ? manifest.practice.pool : { id: pool, wasmHash: '', reserves: [] },
    ...(manifest.practice?.checkWallet ? { checkWallet: manifest.practice.checkWallet } : {}),
    ...(manifest.practice?.coverProvider ? { coverProvider: manifest.practice.coverProvider } : {}),
    // a manifest that already had a pool was set up with the operator's one faucet allocation
    // (and, to be safe, the pool admin's: if either had one, neither is asked again)
    faucetAllocated: manifest.practice?.faucetAllocated ?? (manifest.practice?.pool ? [operator.publicKey(), poolAdmin.publicKey()] : []),
  };
  manifest.practice = record;
  persist();

  const poolSpec = await specOfContract(chain, pool);
  const listed = await chain.view<string[]>(viewer, pool, 'get_reserve_list');
  for (const [asset] of priced) {
    if (!listed.includes(asset)) await addReserve(chain, poolAdmin, pool, poolSpec, asset, { factor: PRACTICE.riskFactor });
  }
  const config = await chain.view<{ status: number }>(viewer, pool, 'get_config');
  if (config.status !== 2) await chain.invoke(poolAdmin, pool, 'set_status', [u32(2)], { label: 'pool status 2 (open for supply, borrowing off)' });
  const reserves = await readReserves(chain, viewer, pool);
  say(`  ${reserves.length} reserves, c = l = ${PRACTICE.riskFactor / 1e7}, status 2`);
  record.pool = { id: pool, wasmHash: (await chain.wasmHashOf(pool)) ?? '', reserves };
  manifest.practice = record;
  persist();

  step("The pool admin's own cover in Blend's real backstop");
  try {
    const practiceRecord = manifest.practice;
    const provider = await fundBackstop(chain, poolAdmin, pool, practiceRecord.faucetAllocated ?? [], (account) => {
      practiceRecord.faucetAllocated = [...new Set([...(practiceRecord.faucetAllocated ?? []), account])];
      persist();
    });
    practiceRecord.coverProvider = provider.account;
    persist();
  } catch (error) {
    if (!(error instanceof FaucetUnavailable)) throw error;
    say(error.message);
    incomplete.push('backstop cover (faucet unreachable)');
  }

  step('Recorded facts about the contracts we depend on');
  const cometLp = await chain.view<string>(viewer, KNOWN.blendBackstop, 'backstop_token');
  const hashOf = async (id: string): Promise<string> => (await chain.wasmHashOf(id)) ?? '';
  manifest.blend = {
    factory: KNOWN.blendFactory,
    backstop: KNOWN.blendBackstop,
    cometLp,
    wasmHashes: {
      factory: await hashOf(KNOWN.blendFactory),
      backstop: await hashOf(KNOWN.blendBackstop),
      cometLp: await hashOf(cometLp),
      pool: await hashOf(pool),
      adapter: await hashOf(adapter.id),
      reflectorFeed: await hashOf(KNOWN.reflectorFeed),
    },
  };
  persist();

  step('A wallet, supplied and armed through the batch helper, reading alarm 0');
  const helper = manifest.contracts.batchHelper?.id as string;
  const passkey = loadSecretJson<SoftPasskey>(dir, 'check-wallet-passkey.json') ?? newSoftPasskey();
  saveSecretJson(dir, 'check-wallet-passkey.json', passkey);
  const { wallet } = await SoftWallet.create(chain, feePayer, passkey);
  const xlmIndex = reserves.find((reserve) => reserve.asset === xlm)?.index as number;
  let rule = await wallet.findExitRule(viewer, pool, policy);
  if (rule === undefined) {
    // funded by balance, not by "just created": a run that died after creating the wallet is finished by the next one
    if ((await tokenBalance(chain, viewer, xlm, wallet.address)) < 2n * WALLET_SUPPLY) await chain.friendbot(wallet.address);
    // an exit rule armed for an older pool or policy is retired first: removed (which calls that policy's uninstall), and the supply taken back
    const old = manifest.practice.checkWallet;
    if (old !== undefined && previousPool !== undefined && previousPool !== pool) {
      say(`  retiring rule ${old.armedRule} on the earlier pool ${previousPool}`);
      const stale = await chain.view<unknown>(viewer, wallet.address, 'get_context_rule', [u32(old.armedRule)]).then(() => true, () => false);
      if (stale) await wallet.removeRule(feePayer, old.armedRule);
      const earlier = await chain.view<{ config: { index: number } }>(viewer, previousPool, 'get_reserve', [addr(xlm)]);
      if (((await positions(chain, viewer, previousPool, wallet.address)).supply.get(earlier.config.index) ?? 0n) > 0n) {
        await wallet.call(feePayer, previousPool, 'submit', submitArgs(wallet.address, [request(REQUEST.withdraw, xlm, 2n ** 127n - 1n)]), 0, true, { label: 'wallet takes its supply back from the earlier pool' });
      }
    }
    const supplied = (await positions(chain, viewer, pool, wallet.address)).supply.get(xlmIndex) ?? 0n;
    if (supplied === 0n) {
      const tx = await wallet.supplyAndArm(feePayer, { helper, pool, asset: xlm, amount: WALLET_SUPPLY, policy, level: 0 });
      say(`  supply and arm through the helper: ${tx.instructions} instructions, ${tx.passkeySignatures} passkey signature, fee charged ${tx.feeCharged} stroops`);
    } else {
      const result = await wallet.armExitRule(feePayer, { pool, supplied: xlm, level: 0, policy });
      say(`  already supplied; armed Standard: ${result.tx.instructions} instructions, fee charged ${result.tx.feeCharged} stroops`);
    }
    rule = await wallet.findExitRule(viewer, pool, policy);
  }
  if (rule === undefined) throw new UserError('The wallet has no exit rule for the new pool after arming.');
  manifest.practice.checkWallet = { id: wallet.address, armedRule: rule, pool, policy };
  persist();
  const alarm = await chain.view<number>(viewer, policy, 'alarm', [addr(wallet.address), u32(rule)]);
  say(`  wallet ${wallet.address}, rule ${rule}, alarm ${alarm}`);
  if (alarm !== 0) incomplete.push(`check wallet reads alarm ${alarm}, not 0 (the market may still be settling)`);

  step('Result');
  if (incomplete.length > 0) {
    say(`NOT COMPLETE: ${incomplete.join('; ')}`);
    process.exitCode = 1;
  } else say(changed ? 'Practice stack is set up. Manifest updated.' : 'Nothing to do: the practice stack is already set up and the manifest is unchanged.');
}

/**
 * Deposits LP tokens behind our pool from `depositor`'s own account. The faucet is asked only when the account holds no
 * LP and has not had an allocation before (one per account we own, server side, never moved between accounts): an
 * account on `allocated` that holds no LP stops the run instead.
 */
export async function fundBackstop(chain: Chain, depositor: Keypair, pool: string, allocated: string[], onAllocated: (account: string) => void = () => undefined): Promise<{ account: string; allocated: boolean }> {
  const account = depositor.publicKey();
  const comet = await chain.view<string>(account, KNOWN.blendBackstop, 'backstop_token');
  if ((await backstopShares(chain, account, KNOWN.blendBackstop, pool, account)) > 0n) {
    say('  the pool admin already backs the pool');
    return { account, allocated: false };
  }
  // tokens an earlier run received from the faucet and did not get as far as depositing are deposited first
  const depositHeld = async (): Promise<void> => {
    const tokens = await chain.view<string[]>(account, comet, 'get_tokens');
    for (const token of tokens) {
      const balance = await tokenBalance(chain, account, token, account);
      if (balance > 0n) {
        await chain.invoke(depositor, comet, 'dep_tokn_amt_in_get_lp_tokns_out', [addr(token), i128(balance), i128(1n), addr(account)], { label: 'comet: single-sided deposit' });
      }
    }
  };
  let lp = await tokenBalance(chain, account, comet, account);
  let asked = false;
  if (lp < UNIT) {
    await depositHeld();
    lp = await tokenBalance(chain, account, comet, account);
  }
  if (lp < UNIT) {
    if (allocated.includes(account)) {
      throw new UserError(`${account} has already had its one faucet allocation and holds no LP. Not asking again. A second allocation, or moving LP between our accounts, is Midas's decision.`);
    }
    say('  no LP held: one faucet allocation for this account (server side, its own trustlines only)');
    const hash = await requestFaucetAllocation(chain, depositor);
    asked = true;
    // recorded at once: a failure in the deposits below must not make the next run ask again
    onAllocated(account);
    say(`  faucet transaction ${hash}`);
    await depositHeld();
    lp = await tokenBalance(chain, account, comet, account);
  }
  await chain.invoke(depositor, KNOWN.blendBackstop, 'deposit', [addr(account), addr(pool), i128(lp)], { label: `backstop deposit of ${Number(lp) / 1e7} LP behind our pool` });
  return { account, allocated: asked };
}

/** The price the adapter answers for an asset now, or undefined when it answers "no price". */
async function adapterPrice(chain: Chain, viewer: string, adapter: string, asset: string): Promise<{ price: bigint; timestamp: bigint } | undefined> {
  const answer = await chain.view<{ price: bigint; timestamp: bigint } | null>(viewer, adapter, 'lastprice', [stellarAsset(asset)]);
  return answer ?? undefined;
}

/**
 * Moves the practice market to `target` with one real swap and watches the adapter answer for the asset while the jump
 * works through. The adapter compares the latest round with the one before it, so a jump beyond its limit must give
 * "no price" for exactly one round. Anything else stops the run: the stack is not built on an adapter that behaves differently.
 */
async function moveMarket(
  chain: Chain,
  context: { operator: Keypair; trader: Keypair; market: string; prac: string; qusd: string; adapter: string; viewer: string; target: bigint; balances: () => Promise<{ token: bigint; quote: bigint }> },
): Promise<void> {
  const { operator, trader, market, prac, qusd, adapter, viewer, target } = context;
  const { token, quote } = await context.balances();
  const swap = swapToPrice(token, quote, target);
  const side = swap.sellQuote ? qusd : prac;
  if ((await tokenBalance(chain, viewer, side, trader.publicKey())) < swap.amount) {
    await chain.invoke(operator, side, 'mint', [addr(trader.publicKey()), i128(swap.amount * 2n)], { label: 'mint the trader what the swap needs', quiet: true });
  }
  const answer = async (): Promise<string> => {
    const price = await adapterPrice(chain, viewer, adapter, prac);
    const round = await chain.view<bigint>(viewer, market, 'last_timestamp');
    return `${round}:${price === undefined ? 'none' : String(Number(price.price) / 1e7)}`;
  };
  // a jump still working through the adapter would be counted as part of this one
  await waitFor('the adapter to price PRAC before the swap', 240, async () => ((await adapterPrice(chain, viewer, adapter, prac)) === undefined ? undefined : true));
  say(`  before: adapter answers ${await answer()}`);
  const sent = await chain.invoke(trader, market, 'swap', [addr(trader.publicKey()), bool(swap.sellQuote), i128(swap.amount)], { label: `swap ${Number(swap.amount) / 1e7} ${swap.sellQuote ? 'QUSD for PRAC' : 'PRAC for QUSD'}` });
  say(`  swap tx ${sent.hash}`);
  const roundsWithoutPrice = new Set<string>();
  const seen: string[] = [];
  const deadline = Date.now() + 300_000;
  let recovered = false;
  while (Date.now() < deadline && !recovered) {
    const now = await answer();
    if (seen[seen.length - 1] !== now) {
      seen.push(now);
      say(`  adapter answers (market round : price) ${now}`);
    }
    const [round, value] = now.split(':') as [string, string];
    if (value === 'none') roundsWithoutPrice.add(round);
    else if (roundsWithoutPrice.size > 0) recovered = true;
    await sleep(4000);
  }
  say(`  rounds with no price after the jump: ${roundsWithoutPrice.size}`);
  if (!recovered || roundsWithoutPrice.size !== 1) {
    throw new UserError(`The adapter gave "no price" for ${roundsWithoutPrice.size} rounds (recovered: ${String(recovered)}), not exactly one. Stopping before the pool is built on it.`);
  }
}

if (import.meta.main) run(main);
