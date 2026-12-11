// Sets up Stack 2 on testnet: our own instance of Blend's contracts (Blend's published bytes, never rebuilt) with practice tokens
// only, two practice markets behind our own deployment of the live adapter code, our own observer and exit policy (the same frozen
// wasm as Stack 1, with this stack's factory and backstop and no reference feeds), and one pool per run number.
// Usage: setup-stack2.ts --run N. Every step looks at what exists first, so running it again changes nothing.
// Only our own accounts and contracts are written. Blend's faucet is never used; friendbot funds our own new accounts.
import { Address, Asset, Keypair, Operation, scValToNative, xdr } from '@stellar/stellar-sdk';
import { ensureFunded, loadAccounts } from './lib/accounts.ts';
import { addReserve, backstopShares, readReserves, specOfContract, tokenBalance } from './lib/blend.ts';
import { Chain, SimulationError, addr, i128, u32, vec } from './lib/chain.ts';
import { BLEND_WASM, STACK2, loadNetwork } from './lib/config.ts';
import { blendWasm, ensureAssetContract, ensureContract, ensureWasm, fixedSalt, loadWasm, sha256, toolVersions } from './lib/deploy.ts';
import { ensureKey } from './lib/keys.ts';
import { UserError, run, say, step, waitFor } from './lib/log.ts';
import { readManifest, writeManifest } from './lib/manifest.ts';
import type { Deployed, Manifest, Stack2Pool, Stack2Record } from './lib/manifest.ts';
import { adapterArgs, backstopArgs, backstopThreshold, factoryArgs, factoryStorageProblems, instanceStorage, label, stack2Ids } from './lib/stack2.ts';

const UNIT = 10_000_000n;
const ZERO_CONTRACT = Address.contract(Buffer.alloc(32)).toString();
const symbolOf = (name: string): xdr.ScVal => xdr.ScVal.scvSymbol(name);
const otherAsset = (name: string): xdr.ScVal => vec([symbolOf('Other'), symbolOf(name)]);
const stellarAsset = (id: string): xdr.ScVal => vec([symbolOf('Stellar'), addr(id)]);
const mentions = (value: unknown, text: string): boolean => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).includes(text);

/** `--comet C...`: recovery only. The comet pool of a first run that died before the manifest was written (its address cannot be derived). It is checked against the chain before it is used. */
export function parseComet(argv: string[]): string | undefined {
  const at = argv.indexOf('--comet');
  if (at === -1) return undefined;
  const value = argv[at + 1];
  if (value === undefined || !/^C[A-Z2-7]{55}$/.test(value)) throw new UserError('--comet takes a contract address.');
  return value;
}

export function parseRun(argv: string[]): number {
  const at = argv.indexOf('--run');
  const value = at === -1 ? undefined : argv[at + 1];
  if (value === undefined || !/^[1-9][0-9]{0,5}$/.test(value)) throw new UserError('Usage: setup-stack2.ts --run N (a whole number from 1). Each run has its own pool.');
  return Number(value);
}

/** The pool's name for a run, and the salt the factory deploys it with. Both follow from the run number and the adapter alone. */
export const poolName = (runNumber: number): string => `${STACK2.poolBaseName}-run${runNumber}`;
export const poolSalt = (runNumber: number, adapter: string): Buffer => sha256(Buffer.from(`astro-la-vista/stack2/pool/${poolName(runNumber)}/${adapter}`));

/** A pool an earlier run made is activated again only while it is still being set up (6) or already Active (0); any other status was set by an attack or by Blend and is left alone. */
export const refusesReactivation = (status: number): boolean => status !== 0 && status !== 6;

interface PoolData {
  q4w_pct: bigint;
  tokens: bigint;
  blnd: bigint;
  usdc: bigint;
  token_spot_price: bigint;
}

async function main(): Promise<void> {
  const runNumber = parseRun(process.argv.slice(2));
  const recoveredComet = parseComet(process.argv.slice(2));
  const chain = new Chain(loadNetwork());
  if (chain.network.name !== 'testnet') throw new UserError('Stack 2 is set up on testnet only.');
  const base = readManifest(undefined, chain.network.passphrase);
  const stack1 = base?.practice;
  if (!base || !stack1 || !stack1.assets['QUSD'] || !stack1.adapter) throw new UserError('Stack 1 is not set up (no QUSD or adapter in the manifest). Run setup-practice.ts first.');
  const manifest: Manifest = structuredClone(base);
  const { operator, poolAdmin } = await loadAccounts(chain);
  const secrets = chain.network.secretsDir;
  const viewer = operator.publicKey();
  let changed = false;
  const persist = (): void => {
    changed = writeManifest(manifest) || changed;
  };

  step('Accounts (our own: lender, borrower, attacker, filler; friendbot only)');
  const extra = {} as Record<'lender' | 'borrower' | 'attacker' | 'filler', Keypair>;
  for (const name of ['lender', 'borrower', 'attacker', 'filler'] as const) {
    extra[name] = ensureKey(secrets, name).keypair;
    await ensureFunded(chain, extra[name], name, 50);
    say(`  ${name} ${extra[name].publicKey()}`);
  }

  step('Practice tokens (operator issued; QUSD reused from Stack 1)');
  const tokens: Record<string, string> = { QUSD: stack1.assets['QUSD'] };
  for (const code of STACK2.tokens) {
    const ensured = await ensureAssetContract(chain, operator, new Asset(code, operator.publicKey()));
    tokens[code] = ensured.id;
    say(`  ${code} ${ensured.id}${ensured.deployed ? ' (deployed)' : ''}`);
  }
  const mintTo = async (code: string, to: string, amount: bigint): Promise<void> => {
    if ((await tokenBalance(chain, viewer, tokens[code] as string, to)) < amount) {
      await chain.invoke(operator, tokens[code] as string, 'mint', [addr(to), i128(amount)], { label: `mint ${Number(amount) / 1e7} ${code}`, quiet: true });
    }
  };

  step("Blend's published code (read from the ledger, hash checked, uploaded only if missing)");
  const hashes: Record<string, Buffer> = {};
  for (const name of Object.keys(BLEND_WASM) as (keyof typeof BLEND_WASM)[]) {
    const bytes = await blendWasm(chain, name);
    const ensured = await ensureWasm(chain, operator, bytes, `blend ${name}`);
    hashes[name] = ensured.hash;
    say(`  ${name} ${ensured.hash.toString('hex')} ${bytes.length} bytes${ensured.uploaded ? ' (uploaded)' : ''}`);
  }

  const record = (existing: Deployed | undefined, id: string, wasm: Buffer, hash: Buffer, ledger: number | undefined, args: Deployed['constructorArgs']): Deployed =>
    existing?.id === id ? existing : { id, wasmHash: hash.toString('hex'), wasmBytes: wasm.length, deployedAtLedger: ledger ?? 0, tools: toolVersions(), constructorArgs: args };

  step('Our own code that Stack 2 shares: market, observer, exit policy, adapter');
  const marketWasm = loadWasm('practice_market');
  const market = await ensureWasm(chain, operator, marketWasm, 'practice market');
  const observerWasm = loadWasm('observer');
  const observer = await ensureWasm(chain, operator, observerWasm, 'observer');
  const policyWasm = loadWasm('exit_policy');
  const policy = await ensureWasm(chain, operator, policyWasm, 'exit policy');
  // the adapter's code is the live adapter's, already on testnet from Stack 1; its bytes are read from there and must hash to the recorded value
  const adapterHash = Buffer.from(stack1.adapter.wasmHash, 'hex');
  const adapterWasm = Buffer.from(await chain.server.getContractWasmByHash(adapterHash));
  if (sha256(adapterWasm).toString('hex') !== stack1.adapter.wasmHash) throw new UserError('The adapter code on testnet does not hash to the value recorded for Stack 1.');
  step('Comet factory and the backstop token (Comet LP)');
  const cometFactory = await ensureContract(chain, operator, label.cometFactory, hashes['cometFactory'] as Buffer, []);
  say(`  comet factory ${cometFactory.id} ${cometFactory.deployed ? '(deployed)' : '(already there)'}`);
  // a second init is refused by the factory itself (contract error 7, already initialized), which a simulation shows without a write
  const initialized = await chain.simulate(viewer, Operation.invokeContractFunction({ contract: cometFactory.id, function: 'init', args: [xdr.ScVal.scvBytes(hashes['comet'] as Buffer)] })).then(
    () => false,
    (error: unknown) => {
      if (error instanceof SimulationError && (error.codes.includes(7) || /ExistingValue/.test(error.message))) return true;
      throw error;
    },
  );
  if (!initialized) await chain.invoke(operator, cometFactory.id, 'init', [xdr.ScVal.scvBytes(hashes['comet'] as Buffer)], { label: 'comet factory init (comet code)' });
  const stored = manifest.stack2;
  let comet = stored?.blend.comet ?? recoveredComet;
  if (recoveredComet !== undefined && !(await chain.view<boolean>(viewer, cometFactory.id, 'is_c_pool', [addr(recoveredComet)]))) {
    throw new UserError(`${recoveredComet} was not made by this stack's comet factory.`);
  }
  if (comet === undefined || !(await chain.contractExists(comet))) {
    await mintTo('PBLND', operator.publicKey(), STACK2.comet.blnd);
    await mintTo('PUSDC', operator.publicKey(), STACK2.comet.usdc);
    const made = await chain.invoke(
      operator,
      cometFactory.id,
      'new_c_pool',
      [
        xdr.ScVal.scvBytes(fixedSalt(label.comet)),
        addr(operator.publicKey()),
        vec([addr(tokens['PBLND'] as string), addr(tokens['PUSDC'] as string)]),
        vec(STACK2.comet.weights.map(i128)),
        vec([i128(STACK2.comet.blnd), i128(STACK2.comet.usdc)]),
        i128(STACK2.comet.swapFee),
      ],
      { label: 'comet pool: 2,000,000 PBLND and 12,500 PUSDC, 80/20, fee 0.3 percent' },
    );
    comet = scValToNative(made.returnValue as xdr.ScVal) as string;
    say(`  comet ${comet}`);
  } else say(`  comet ${comet} (already there)`);
  const ids = stack2Ids({
    passphrase: chain.network.passphrase,
    operator: operator.publicKey(),
    poolAdmin: poolAdmin.publicKey(),
    tokens,
    hashes: { market: market.hash.toString('hex'), adapter: stack1.adapter.wasmHash, observer: observer.hash.toString('hex'), policy: policy.hash.toString('hex') },
    comet,
  });
  // written at once: the Comet pool's address cannot be derived, so it must not be lost to a crash in the steps below
  manifest.stack2 ??= {
    run: runNumber,
    served: [runNumber],
    accounts: { lender: extra.lender.publicKey(), borrower: extra.borrower.publicKey(), attacker: extra.attacker.publicKey(), filler: extra.filler.publicKey() },
    tokens,
    blend: {
      cometFactory: ids.cometFactory,
      comet,
      emitter: ids.emitter,
      emitterInitialized: false,
      factory: ids.factory,
      backstop: ids.backstop,
      wasmHashes: Object.fromEntries(Object.entries(hashes).map(([name, hash]) => [name, hash.toString('hex')])),
    },
    markets: { collateral: ids.collateralMarket, stable: ids.stableMarket },
    pools: [],
  };
  persist();
  const controller = await chain.view<string>(viewer, comet, 'get_controller');
  if (controller !== ZERO_CONTRACT) {
    await chain.invoke(operator, comet, 'set_controller', [addr(ZERO_CONTRACT)], { label: 'comet: controller revoked (set to the zero address)' });
  }
  const lpSupply = await chain.view<bigint>(viewer, comet, 'get_total_supply');
  say(`  controller ${await chain.view<string>(viewer, comet, 'get_controller')}, LP supply ${Number(lpSupply) / 1e7}`);
  const cometHash = (await chain.wasmHashOf(comet)) ?? '';
  if (cometHash !== BLEND_WASM.comet) throw new UserError(`The comet pool runs ${cometHash}, not Blend's published ${BLEND_WASM.comet}.`);

  step('Emitter, pool factory and backstop (fixed label-only salts for the two that refer to each other)');
  const emitter = await ensureContract(chain, operator, label.emitter, hashes['emitter'] as Buffer, []);
  const factory = await ensureContract(chain, operator, label.factory, hashes['factory'] as Buffer, factoryArgs(ids.backstop, tokens['PBLND'] as string), fixedSalt(label.factory));
  const backstop = await ensureContract(chain, operator, label.backstop, hashes['backstop'] as Buffer, backstopArgs(comet, emitter.id, tokens['PBLND'] as string, tokens['PUSDC'] as string, factory.id));
  for (const [name, found, expected] of [['emitter', emitter.id, ids.emitter], ['factory', factory.id, ids.factory], ['backstop', backstop.id, ids.backstop], ['comet factory', cometFactory.id, ids.cometFactory]] as const) {
    if (found !== expected) throw new UserError(`The ${name} landed at ${found}, not at ${expected}. Stopping.`);
  }
  say(`  emitter ${emitter.id}\n  factory ${factory.id}\n  backstop ${backstop.id}`);
  const problems = factoryStorageProblems(await instanceStorage(chain, factory.id), backstop.id, tokens['PBLND'] as string);
  if (problems.length > 0) throw new UserError(`The factory at ${factory.id} was not made with this stack's arguments: ${problems.join('; ')}.`);
  let emitterInitialized = true;
  const emitterBackstop = await chain.view<string>(viewer, emitter.id, 'get_backstop').catch(() => undefined);
  if (emitterBackstop !== backstop.id) {
    const call = Operation.invokeContractFunction({ contract: emitter.id, function: 'initialize', args: [addr(tokens['PBLND'] as string), addr(backstop.id), addr(comet)] });
    try {
      await chain.simulate(viewer, call);
      await chain.invoke(operator, emitter.id, 'initialize', [addr(tokens['PBLND'] as string), addr(backstop.id), addr(comet)], { label: 'emitter initialize' });
    } catch (error) {
      if (!(error instanceof SimulationError)) throw error;
      emitterInitialized = false;
      say(`  the emitter's initialize failed in simulation (${error.message.slice(0, 200)}); the emitter stays deployed and uninitialized, which only matters for emissions`);
    }
  }
  const record2: Stack2Record = {
    run: manifest.stack2?.run ?? runNumber,
    served: manifest.stack2?.served ?? [runNumber],
    accounts: { lender: extra.lender.publicKey(), borrower: extra.borrower.publicKey(), attacker: extra.attacker.publicKey(), filler: extra.filler.publicKey() },
    tokens,
    blend: {
      cometFactory: cometFactory.id,
      comet,
      emitter: emitter.id,
      emitterInitialized,
      factory: factory.id,
      backstop: backstop.id,
      wasmHashes: Object.fromEntries(Object.entries(hashes).map(([name, hash]) => [name, hash.toString('hex')])),
    },
    markets: { collateral: ids.collateralMarket, stable: ids.stableMarket },
    ...(manifest.stack2?.adapter ? { adapter: manifest.stack2.adapter } : {}),
    ...(manifest.stack2?.observer ? { observer: manifest.stack2.observer } : {}),
    ...(manifest.stack2?.exitPolicy ? { exitPolicy: manifest.stack2.exitPolicy } : {}),
    pools: manifest.stack2?.pools ?? [],
  };
  manifest.stack2 = record2;
  persist();

  step('Two practice markets (PCOL thin, PUSDC deep), both priced in QUSD');
  const marketArgs = (token: string): xdr.ScVal[] => [addr(token), addr(tokens['QUSD'] as string), u32(STACK2.marketRoundSeconds)];
  const marketIds: Record<'PCOL' | 'PUSDC', string> = { PCOL: ids.collateralMarket, PUSDC: ids.stableMarket };
  for (const code of ['PCOL', 'PUSDC'] as const) {
    const made = await ensureContract(chain, operator, label.market, market.hash, marketArgs(tokens[code] as string));
    if (made.id !== marketIds[code]) throw new UserError(`The ${code} market landed at ${made.id}, not at ${marketIds[code]}. Stopping.`);
    const seed = code === 'PCOL' ? STACK2.markets.collateralSeed : STACK2.markets.stableSeed;
    const open = await chain.simulate(viewer, Operation.invokeContractFunction({ contract: made.id, function: 'open', args: [] })).then(
      () => false,
      (error: unknown) => (error instanceof SimulationError && error.codes.includes(2) ? true : false),
    );
    if (!open) {
      await mintTo(code, made.id, seed);
      await mintTo('QUSD', made.id, seed);
      await chain.invoke(operator, made.id, 'open', [], { label: `open the ${code} market (1 ${code} = 1 QUSD)` });
    }
    say(`  ${code} market ${made.id} ${made.deployed ? '(deployed)' : '(already there)'}${open ? ', open' : ', opened now'}`);
  }

  step("The price adapter (the live adapter's code, our own instance)");
  const adapter = await ensureContract(chain, poolAdmin, label.adapter, adapterHash, adapterArgs(poolAdmin.publicKey()));
  if (adapter.id !== ids.adapter) throw new UserError(`The adapter landed at ${adapter.id}, not at ${ids.adapter}. Stopping.`);
  say(`  ${adapter.id} ${adapter.deployed ? '(deployed)' : '(already there)'}`);
  const oracles = await chain.view<unknown>(viewer, adapter.id, 'oracles');
  for (const code of ['PCOL', 'PUSDC'] as const) {
    if (!mentions(oracles, marketIds[code])) await chain.invoke(poolAdmin, adapter.id, 'add_oracle', [addr(marketIds[code])], { label: `adapter: add the ${code} market`, quiet: true });
  }
  for (const code of ['PCOL', 'PUSDC'] as const) {
    // the adapter reads a price when an asset is added, so each market needs a closed round first
    await waitFor(`the ${code} market to close its first round`, 240, async () => {
      try {
        return (await chain.view<unknown>(viewer, marketIds[code], 'lastprice', [otherAsset(code)])) === null ? undefined : true;
      } catch {
        return undefined;
      }
    });
    const listed = await chain.view<unknown>(viewer, adapter.id, 'assets');
    const maxDeviation = STACK2.maxDeviation[code] as number;
    if (!mentions(listed, tokens[code] as string)) {
      await chain.invoke(poolAdmin, adapter.id, 'add_asset', [stellarAsset(tokens[code] as string), addr(marketIds[code]), otherAsset(code), u32(maxDeviation)], { label: `adapter: add ${code} (max deviation ${maxDeviation}%)`, quiet: true });
    }
  }
  manifest.stack2.adapter = { id: adapter.id, wasmHash: stack1.adapter.wasmHash, sourceContract: stack1.adapter.sourceContract };
  persist();

  step('Observer 2 and exit policy 2 (the same frozen wasm, this stack, no reference feeds)');
  const observerContract = await ensureContract(chain, operator, label.observer, observer.hash, [addr(factory.id), addr(backstop.id)]);
  const policyContract = await ensureContract(chain, operator, label.policy, policy.hash, [addr(factory.id), addr(backstop.id), addr(observerContract.id), vec([])]);
  if (observerContract.id !== ids.observer || policyContract.id !== ids.policy) throw new UserError('The observer or the policy landed at an address other than the one recomputed from its arguments. Stopping.');
  say(`  observer ${observerContract.id} ${observerContract.deployed ? '(deployed)' : '(already there)'}\n  policy ${policyContract.id} ${policyContract.deployed ? '(deployed)' : '(already there)'}`);
  const observed = await chain.view<[string, string]>(viewer, observerContract.id, 'config');
  const trusted = await chain.view<[string, string]>(viewer, policyContract.id, 'config');
  if (observed[0] !== factory.id || observed[1] !== backstop.id || trusted[0] !== factory.id || trusted[1] !== backstop.id) throw new UserError('The observer or the policy does not name this stack\'s factory and backstop.');
  const sources = await chain.view<[string, string[]]>(viewer, policyContract.id, 'sources');
  if (sources[0] !== observerContract.id || sources[1].length !== 0) throw new UserError('The policy does not use observer 2 with an empty reference list.');
  manifest.stack2.observer = record(manifest.stack2.observer, observerContract.id, observerWasm, observer.hash, observerContract.ledger, { factory: factory.id, backstop: backstop.id });
  manifest.stack2.exitPolicy = record(manifest.stack2.exitPolicy, policyContract.id, policyWasm, policy.hash, policyContract.ledger, {
    factory: factory.id,
    backstop: backstop.id,
    observer: observerContract.id,
    references: '',
  });
  persist();

  step(`Pool for run ${runNumber}, from our own factory`);
  const name = poolName(runNumber);
  const existing = manifest.stack2.pools.find((pool) => pool.run === runNumber);
  const factorySpec = await specOfContract(chain, factory.id);
  let poolId = existing?.id;
  if (poolId !== undefined && !(await chain.view<boolean>(viewer, factory.id, 'is_pool', [addr(poolId)]))) {
    throw new UserError(`The manifest names ${poolId} as the pool of run ${runNumber}, but this stack's factory does not know it. Not touching it.`);
  }
  if (poolId === undefined) {
    const args = factorySpec.funcArgsToScVals('deploy', {
      admin: poolAdmin.publicKey(),
      name,
      salt: poolSalt(runNumber, adapter.id),
      oracle: adapter.id,
      backstop_take_rate: 1_000_000,
      max_positions: 6,
      min_collateral: 10_000_000n,
    });
    const call = Operation.invokeContractFunction({ contract: factory.id, function: 'deploy', args });
    // the simulation says where the pool will be. It cannot when the pool is already there (a run that died between the deploy and the manifest write): that run number is then burned and the next one is used
    const predicted = await chain.simulate(poolAdmin.publicKey(), call).then(
      (sim) => ('result' in sim && sim.result ? (scValToNative(sim.result.retval) as string) : undefined),
      () => undefined,
    );
    if (predicted !== undefined && (await chain.contractExists(predicted))) poolId = predicted;
    else {
      const deployed = await chain.send(poolAdmin, call, { label: `pool ${name} deployed by our factory` });
      poolId = scValToNative(deployed.returnValue as xdr.ScVal) as string;
    }
  }
  say(`  ${name}: ${poolId}`);
  const poolEntry: Stack2Pool = existing ?? { run: runNumber, id: poolId, wasmHash: (await chain.wasmHashOf(poolId)) ?? '', reserves: [] };
  if (poolEntry.wasmHash !== BLEND_WASM.pool) throw new UserError(`The pool runs ${poolEntry.wasmHash}, not Blend's published ${BLEND_WASM.pool}.`);
  if (!existing) manifest.stack2.pools.push(poolEntry);
  persist();

  const poolSpec = await specOfContract(chain, poolId);
  const listed = await chain.view<string[]>(viewer, poolId, 'get_reserve_list');
  for (const [code, settings] of [['PUSDC', { factor: STACK2.reserve.factor, maxUtil: STACK2.reserve.pusdcMaxUtil }], ['PCOL', { factor: STACK2.reserve.factor }]] as const) {
    if (!listed.includes(tokens[code] as string)) await addReserve(chain, poolAdmin, poolId, poolSpec, tokens[code] as string, settings);
  }
  poolEntry.reserves = await readReserves(chain, viewer, poolId);
  persist();
  say(`  reserves ${poolEntry.reserves.map((reserve) => `${reserve.index}:${reserve.asset}`).join(', ')}`);

  step('Backstop deposit of every LP token, then status Active and the update_status check');
  if ((await backstopShares(chain, viewer, backstop.id, poolId, operator.publicKey())) === 0n) {
    const held = await tokenBalance(chain, viewer, comet, operator.publicKey());
    if (held < STACK2.backstopLp) {
      // a later run's pool needs LP of its own: a proportional join of the Comet pool with freshly minted practice tokens (the first run uses the LP the Comet pool was made with)
      const supply = await chain.view<bigint>(viewer, comet, 'get_total_supply');
      const need = STACK2.backstopLp - held;
      const maxBlnd = ((await tokenBalance(chain, viewer, tokens['PBLND'] as string, comet)) * need * 2n) / supply + UNIT;
      const maxUsdc = ((await tokenBalance(chain, viewer, tokens['PUSDC'] as string, comet)) * need * 2n) / supply + UNIT;
      await mintTo('PBLND', operator.publicKey(), maxBlnd);
      await mintTo('PUSDC', operator.publicKey(), maxUsdc);
      await chain.invoke(operator, comet, 'join_pool', [i128(need), vec([i128(maxBlnd), i128(maxUsdc)]), addr(operator.publicKey())], { label: `comet: join for ${Number(need) / 1e7} LP` });
    }
    await chain.invoke(operator, backstop.id, 'deposit', [addr(operator.publicKey()), addr(poolId), i128(STACK2.backstopLp)], { label: `backstop deposit of ${Number(STACK2.backstopLp) / 1e7} LP behind ${name}` });
  }
  const data = await chain.view<PoolData>(viewer, backstop.id, 'pool_data', [addr(poolId)]);
  const threshold = backstopThreshold(data.blnd, data.usdc);
  say(`  backstop tokens ${data.tokens}, blnd ${data.blnd}, usdc ${data.usdc}, queued ${data.q4w_pct}, threshold T = ${threshold} (alarm 6 line ${STACK2.warningLine})`);
  if (threshold <= STACK2.warningLine) throw new UserError(`The backstop's threshold ${threshold} is not above alarm 6's line ${STACK2.warningLine}. Not setting the pool Active.`);
  const status = async (): Promise<number> => (await chain.view<{ status: number }>(viewer, poolId, 'get_config')).status;
  if (existing !== undefined && refusesReactivation(await status())) {
    // a pool that an earlier run already made and that is not Active was changed by something (an attack, on-ice, frozen): never reactivated here, and never made the default
    throw new UserError(`The pool of run ${runNumber} (${poolId}) has status ${await status()}, not Active. It is not reactivated. Use a new run number.`);
  }
  if ((await status()) !== 0) {
    await chain.invoke(poolAdmin, poolId, 'set_status', [u32(0)], { label: 'pool status 0 (Active)' });
    // the permissionless call anyone can make, sent once for real; later runs only simulate it
    await chain.invoke(operator, poolId, 'update_status', [], { label: 'update_status (permissionless)' });
  }
  const wouldBecome = await chain.view<number>(viewer, poolId, 'update_status');
  if (wouldBecome !== 0) throw new UserError(`update_status would move the pool to status ${wouldBecome}, not Active (0).`);
  const after = await status();
  say(`  status after update_status: ${after}`);
  if (after !== 0) throw new UserError(`update_status left the pool at status ${after}, not Active (0).`);
  say(`  LP supply ${Number(await chain.view<bigint>(viewer, comet, 'get_total_supply')) / 1e7}`);
  // the default run (the pool the site uses for new wallets) is chosen by hand in the deployment record, and a run is watched by the bot
  // and the keeper only when it is listed in "stack2.served": making a run does neither
  if (manifest.stack2.run === undefined) manifest.stack2.run = runNumber;
  persist();

  step('Result');
  say(changed ? `Stack 2, run ${runNumber}, is set up. Manifest updated.` : `Nothing to do: Stack 2, run ${runNumber}, is already set up and the manifest is unchanged.`);
}

if (import.meta.main) run(main);
