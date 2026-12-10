// Sets up the practice stack on testnet from an empty funded operator account: practice assets, the
// practice market, Blend's price adapter, a pool from Blend's own factory with c = l = 0.90 reserves,
// the operator's cover in Blend's real backstop, and one armed wallet reading alarm 0.
// Every step checks what already exists, so running it again changes nothing.
import { createHash } from 'node:crypto';
import { Asset, Keypair, Operation, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { loadAccounts } from './lib/accounts.ts';
import { addReserve, backstopShares, positions, readReserves, request, REQUEST, specOfContract, submitArgs, tokenBalance } from './lib/blend.ts';
import { Chain, SimulationError, addr, i128, sym, u32, u64, vec } from './lib/chain.ts';
import { KNOWN, PRACTICE, loadNetwork } from './lib/config.ts';
import { ensureAssetContract, ensureContract, ensureWasm } from './lib/deploy.ts';
import { deployContracts } from './deploy-contracts.ts';
import { FaucetUnavailable, requestFaucetAllocation } from './lib/faucet.ts';
import { loadSecretJson, saveSecretJson } from './lib/keys.ts';
import { run, say, step, waitFor } from './lib/log.ts';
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
  let manifest: Manifest = readManifest() ?? emptyManifest(chain.network.passphrase);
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

  step("Blend's price adapter (bytecode read from mainnet, read only)");
  const mainnet = new rpc.Server(chain.network.mainnetRpcUrl);
  const adapterWasm = Buffer.from(await mainnet.getContractWasmByContractId(KNOWN.mainnetAdapter));
  const adapterCode = await ensureWasm(chain, poolAdmin, adapterWasm, 'price adapter');
  const adapterArgs = [addr(poolAdmin.publicKey()), otherAsset('USD'), u32(7), u64(900)];
  const adapter = await ensureContract(chain, poolAdmin, 'oracle-adapter', adapterCode.hash, adapterArgs);
  say(`  ${adapter.id} ${adapter.deployed ? '(deployed)' : '(already there)'}`);
  const oracles = await chain.view<unknown>(viewer, adapter.id, 'oracles');
  for (const [name, id] of [['Reflector testnet feed', KNOWN.reflectorFeed], ['practice market', market]] as const) {
    if (!mentions(oracles, id)) await chain.invoke(poolAdmin, adapter.id, 'add_oracle', [addr(id)], { label: `adapter: add ${name}` });
  }
  const priced: [string, string, string][] = [
    [assets['PRAC'] as string, market, 'PRAC'],
    [xlm, KNOWN.reflectorFeed, PRACTICE.reflectorSymbols.XLM],
    ...(['TBTC', 'TETH', 'TSOL', 'TADA', 'TLNK', 'TUSD'] as const).map((code): [string, string, string] => [assets[code] as string, KNOWN.reflectorFeed, PRACTICE.reflectorSymbols[code]]),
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
  for (const [asset, oracle, symbol] of priced) {
    const listed = await chain.view<unknown>(viewer, adapter.id, 'assets');
    if (!mentions(listed, asset)) await chain.invoke(poolAdmin, adapter.id, 'add_asset', [stellarAsset(asset), addr(oracle), otherAsset(symbol), u32(10)], { label: `adapter: add ${symbol}`, quiet: true });
  }
  say(`  adapter prices ${priced.length} assets`);

  step("Practice pool, from Blend's v2.1 factory");
  let pool = manifest.practice?.pool?.id;
  const factorySpec = await specOfContract(chain, KNOWN.blendFactory);
  if (pool !== undefined && (await chain.view<boolean>(viewer, KNOWN.blendFactory, 'is_pool', [addr(pool)]))) say(`  ${pool} (already there)`);
  else {
    const salt = createHash('sha256').update(`astro-la-vista/pool/${PRACTICE.poolName}`).digest();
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
    pool: manifest.practice?.pool ?? { id: pool, wasmHash: '', reserves: [] },
    ...(manifest.practice?.checkWallet ? { checkWallet: manifest.practice.checkWallet } : {}),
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

  step("Operator cover in Blend's real backstop");
  try {
    await fundBackstop(chain, operator, pool);
  } catch (error) {
    if (!(error instanceof FaucetUnavailable)) throw error;
    say(error.message);
    incomplete.push('backstop cover (faucet unreachable)');
  }

  step('Recorded facts about the contracts we depend on');
  if (!manifest.blend) {
    const cometLp = await chain.view<string>(viewer, KNOWN.blendBackstop, 'backstop_token');
    const hash = async (id: string): Promise<string> => (await chain.wasmHashOf(id)) ?? '';
    manifest.blend = {
      factory: KNOWN.blendFactory,
      backstop: KNOWN.blendBackstop,
      cometLp,
      wasmHashes: {
        factory: await hash(KNOWN.blendFactory),
        backstop: await hash(KNOWN.blendBackstop),
        cometLp: await hash(cometLp),
        pool: await hash(pool),
        adapter: await hash(adapter.id),
        reflectorFeed: await hash(KNOWN.reflectorFeed),
      },
    };
    persist();
    say('  recorded');
  } else say('  already recorded');

  step('A wallet, supplied and armed, reading alarm 0');
  const passkey = loadSecretJson<SoftPasskey>(dir, 'check-wallet-passkey.json') ?? newSoftPasskey();
  saveSecretJson(dir, 'check-wallet-passkey.json', passkey);
  const { wallet, created } = await SoftWallet.create(chain, feePayer, passkey);
  if (created) await chain.friendbot(wallet.address);
  const xlmIndex = reserves.find((reserve) => reserve.asset === xlm)?.index as number;
  if ((await positions(chain, viewer, pool, wallet.address)).supply.get(xlmIndex) === undefined) {
    await wallet.call(feePayer, pool, 'submit', submitArgs(wallet.address, [request(REQUEST.supply, xlm, WALLET_SUPPLY)]), 0, true, { label: 'wallet supplies 100 XLM (request type 0)' });
  }
  let rule = manifest.practice.checkWallet?.armedRule;
  const armed = rule !== undefined && (await chain.view<unknown>(viewer, policy, 'armed', [addr(wallet.address), u32(rule)]).then(() => true, () => false));
  if (!armed) {
    const result = await wallet.armExitRule(feePayer, { pool, supplied: xlm, level: 0, policy });
    rule = result.rule;
    say(`  armed Standard: arm cost ${result.tx.instructions} instructions, resource fee ${result.tx.resourceFee} stroops`);
  }
  manifest.practice.checkWallet = { id: wallet.address, armedRule: rule as number };
  persist();
  const alarm = await chain.view<number>(viewer, policy, 'alarm', [addr(wallet.address), u32(rule as number)]);
  say(`  wallet ${wallet.address}, rule ${rule}, alarm ${alarm}`);
  if (alarm !== 0) incomplete.push(`check wallet reads alarm ${alarm}, not 0 (the market may still be settling)`);

  step('Result');
  if (incomplete.length > 0) {
    say(`NOT COMPLETE: ${incomplete.join('; ')}`);
    process.exitCode = 1;
  } else say(changed ? 'Practice stack is set up. Manifest updated.' : 'Nothing to do: the practice stack is already set up and the manifest is unchanged.');
}

/** Gives the operator LP tokens (from the faucet when it holds none) and deposits them behind our pool. */
async function fundBackstop(chain: Chain, operator: Keypair, pool: string): Promise<void> {
  const viewer = operator.publicKey();
  const comet = await chain.view<string>(viewer, KNOWN.blendBackstop, 'backstop_token');
  if ((await backstopShares(chain, viewer, KNOWN.blendBackstop, pool, viewer)) > 0n) {
    say('  the operator already backs the pool');
    return;
  }
  let lp = await tokenBalance(chain, viewer, comet, viewer);
  if (lp < UNIT) {
    say('  no LP held: one faucet allocation for this operator account (server side)');
    const hash = await requestFaucetAllocation(chain, operator);
    say(`  faucet transaction ${hash}`);
    const tokens = await chain.view<string[]>(viewer, comet, 'get_tokens');
    for (const token of tokens) {
      const balance = await tokenBalance(chain, viewer, token, viewer);
      if (balance > 0n) {
        await chain.invoke(operator, comet, 'dep_tokn_amt_in_get_lp_tokns_out', [addr(token), i128(balance), i128(1n), addr(viewer)], { label: 'comet: single-sided deposit' });
      }
    }
    lp = await tokenBalance(chain, viewer, comet, viewer);
  }
  await chain.invoke(operator, KNOWN.blendBackstop, 'deposit', [addr(viewer), addr(pool), i128(lp)], { label: `backstop deposit of ${Number(lp) / 1e7} LP behind our pool` });
}

if (import.meta.main) run(main);
