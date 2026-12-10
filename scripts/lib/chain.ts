import {
  Account,
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Network } from './config.ts';
import { UserError } from './log.ts';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Values for contract arguments. */
export const addr = (id: string): xdr.ScVal => new Address(id).toScVal();
export const i128 = (value: bigint | number): xdr.ScVal => nativeToScVal(BigInt(value), { type: 'i128' });
export const u32 = (value: number): xdr.ScVal => xdr.ScVal.scvU32(value);
export const u64 = (value: bigint | number): xdr.ScVal => nativeToScVal(BigInt(value), { type: 'u64' });
export const sym = (value: string): xdr.ScVal => xdr.ScVal.scvSymbol(value);
export const vec = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);
export const bool = (value: boolean): xdr.ScVal => xdr.ScVal.scvBool(value);
/** A struct: a map with symbol keys, sorted by name as the host requires. */
export const struct = (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: sym(name), val: fields[name] as xdr.ScVal })),
  );

export interface TxResult {
  hash: string;
  ledger: number;
  returnValue: xdr.ScVal | undefined;
  instructions: number;
  /** Resource fee of the simulation, in stroops. */
  resourceFee: number;
  /** What the transaction was charged, in stroops, from the network's own result. */
  feeCharged: number;
  /** The resources the simulation asked for. */
  resources: Resources;
}

export interface Resources {
  instructions: number;
  readEntries: number;
  writeEntries: number;
  readBytes: number;
  writeBytes: number;
}

/** The resources of a simulation's transaction data. */
export function resourcesOf(data: xdr.SorobanTransactionData): Resources {
  const { footprint, instructions, diskReadBytes, writeBytes } = data.resources;
  return {
    instructions,
    readEntries: footprint.readOnly.length + footprint.readWrite.length,
    writeEntries: footprint.readWrite.length,
    readBytes: diskReadBytes,
    writeBytes,
  };
}

export interface SendOptions {
  label?: string;
  /** The most the whole transaction may cost, in stroops. */
  maxFee?: number;
  /** Entries a TTL extension or restore applies to. Only for those two operations. */
  footprint?: xdr.LedgerKey[];
  /** If given, an archived entry the transaction needs is restored only when this says it is ours; otherwise the call stops and names the problem. */
  allowRestore?: (key: xdr.LedgerKey) => boolean;
  quiet?: boolean;
}

const DEFAULT_MAX_FEE = 50_000_000;

/** Contract error numbers in a failure text, for example `Error(Contract, #9)` gives 9. */
export function contractErrors(text: string): number[] {
  return [...text.matchAll(/Error\(Contract, #(\d+)\)/g)].map((match) => Number(match[1]));
}

export class Chain {
  readonly network: Network;
  readonly server: rpc.Server;

  constructor(network: Network) {
    this.network = network;
    this.server = new rpc.Server(network.rpcUrl);
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  /** Funds a throwaway account (or contract address) from friendbot. */
  async friendbot(address: string): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await fetch(`${this.network.friendbotUrl}?addr=${encodeURIComponent(address)}`);
      if (response.ok) return;
      await sleep(3000);
    }
    throw new UserError(`Friendbot did not fund ${address}. Try again in a minute.`);
  }

  /** Lumens of a classic account, or undefined when the account does not exist. */
  async xlmBalance(address: string): Promise<number | undefined> {
    try {
      return Number((await this.server.getAccountEntry(address)).balance) / 1e7;
    } catch {
      return undefined;
    }
  }

  private build(source: string, sequence: string, op: xdr.Operation, fee: string, footprint?: xdr.LedgerKey[]): ReturnType<TransactionBuilder['build']> {
    const sorobanData = footprint ? new SorobanDataBuilder().setFootprint(footprint, []).build() : undefined;
    return new TransactionBuilder(new Account(source, sequence), { fee, networkPassphrase: this.network.passphrase, ...(sorobanData ? { sorobanData } : {}) })
      .addOperation(op)
      .setTimeout(90)
      .build();
  }

  /** Simulates one operation as `source`. Throws on failure with the contract error numbers in the message. */
  async simulate(source: string, op: xdr.Operation): Promise<rpc.Api.SimulateTransactionSuccessResponse | rpc.Api.SimulateTransactionRestoreResponse> {
    const account = await this.server.getAccount(source);
    const tx = this.build(source, account.sequenceNumber(), op, '100');
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error);
    return sim;
  }

  /** Reads a contract function without sending anything. */
  async view<T = unknown>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    const sim = await this.simulate(source, Operation.invokeContractFunction({ contract, function: fn, args }));
    if (!('result' in sim) || !sim.result) throw new UserError(`${fn} on ${contract} returned nothing`);
    return scValToNative(sim.result.retval) as T;
  }

  /** Simulates, signs, sends and waits. Restores archived entries first when the simulation asks for it. */
  async send(source: Keypair, op: xdr.Operation, options: SendOptions = {}): Promise<TxResult> {
    const maxFee = options.maxFee ?? DEFAULT_MAX_FEE;
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      const account = await this.server.getAccount(source.publicKey());
      const tx = this.build(source.publicKey(), account.sequenceNumber(), op, '100000', options.footprint);
      const sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error);
      if (rpc.Api.isSimulationRestore(sim)) {
        const keys = sim.restorePreamble.transactionData.build().resources.footprint.readWrite;
        const foreign = options.allowRestore ? keys.filter((key) => !options.allowRestore?.(key)).length : 0;
        if (foreign > 0) throw new UserError(`${options.label ?? 'Transaction'} needs ${foreign} archived entries restored that are not ours; restoring them is someone else's to do. Nothing was sent.`);
        await this.restore(source, sim.restorePreamble);
        continue;
      }
      const prepared = rpc.assembleTransaction(tx, sim).build();
      if (Number(prepared.fee) > maxFee) {
        const r = resourcesOf(sim.transactionData.build());
        throw new UserError(
          `${options.label ?? 'Transaction'} would cost ${prepared.fee} stroops, above the cap of ${maxFee} (resource fee ${sim.minResourceFee}; ${r.instructions} instructions, ${r.readEntries} entries read, ${r.writeEntries} written, ${r.readBytes} bytes read from disk, ${r.writeBytes} bytes written).`,
        );
      }
      prepared.sign(source);
      const sent = await this.server.sendTransaction(prepared);
      const rejection = String((sent.errorResult?.result as { type?: string } | undefined)?.type ?? 'unknown');
      if (sent.status === 'TRY_AGAIN_LATER' || (sent.status === 'ERROR' && rejection === 'txBadSeq')) {
        lastError = new Error(`send ${sent.status} ${rejection}`);
        await sleep(2500);
        continue;
      }
      if (sent.status === 'ERROR') throw new UserError(`${options.label ?? 'Transaction'} was rejected: ${rejection}`);
      const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
      if (done.status === rpc.Api.GetTransactionStatus.FAILED && attempt < 2) {
        // A transaction that simulated fine and then failed on chain usually met a price feed or market that closed a round in
        // between: what a read touches changes with the round, so the footprint the simulation chose no longer fits. Simulate again.
        lastError = new Error(`${options.label ?? 'Transaction'} failed on chain (${sent.hash}); simulating again`);
        console.log(`  ${options.label ?? 'Transaction'} failed on chain after a clean simulation (${sent.hash}); a feed may have moved to a new round. Simulating again.`);
        await sleep(2500);
        continue;
      }
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        throw new UserError(`${options.label ?? 'Transaction'} ${done.status} (${sent.hash})`);
      }
      const resources = resourcesOf(sim.transactionData.build());
      const result: TxResult = {
        hash: sent.hash,
        ledger: done.ledger,
        returnValue: done.returnValue,
        instructions: resources.instructions,
        resourceFee: Number(sim.minResourceFee),
        feeCharged: feeChargedOf(done.resultXdr),
        resources,
      };
      if (!options.quiet && options.label) console.log(`  ${options.label}: tx ${sent.hash}, ${result.instructions} instructions, fee ${prepared.fee}`);
      return result;
    }
    throw new UserError(`${options.label ?? 'Transaction'} did not go through after several tries: ${String(lastError)}`);
  }

  /**
   * Simulates a read as `source` and, when it would touch archived entries, restores them first (the entries come
   * back with the TTL they had at archival plus the minimum). Returns whether anything was restored.
   */
  async restoreIfNeeded(source: Keypair, op: xdr.Operation, options: { allow?: (key: xdr.LedgerKey) => boolean; maxFee?: number } = {}): Promise<{ restored: boolean; hash?: string; skipped?: number }> {
    const account = await this.server.getAccount(source.publicKey());
    const sim = await this.server.simulateTransaction(this.build(source.publicKey(), account.sequenceNumber(), op, '100'));
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error);
    if (!rpc.Api.isSimulationRestore(sim)) return { restored: false };
    // only entries the caller owns are restored; an archived entry of someone else's contract is reported, not written
    const keys = sim.restorePreamble.transactionData.build().resources.footprint.readWrite;
    const foreign = options.allow ? keys.filter((key) => !options.allow?.(key)).length : 0;
    if (foreign > 0) return { restored: false, skipped: foreign };
    return { restored: true, hash: await this.restore(source, sim.restorePreamble, options.maxFee) };
  }

  private async restore(source: Keypair, preamble: { minResourceFee: string; transactionData: { build(): xdr.SorobanTransactionData } }, maxFee?: number): Promise<string> {
    if (maxFee !== undefined && Number(preamble.minResourceFee) > maxFee) {
      throw new UserError(`Restoring would cost ${preamble.minResourceFee} stroops, above the cap of ${maxFee}.`);
    }
    const account = await this.server.getAccount(source.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: String(100_000 + Number(preamble.minResourceFee)),
      networkPassphrase: this.network.passphrase,
      sorobanData: preamble.transactionData.build(),
    })
      .addOperation(Operation.restoreFootprint({}))
      .setTimeout(90)
      .build();
    tx.sign(source);
    const sent = await this.server.sendTransaction(tx);
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new UserError(`Restoring archived entries failed (${sent.hash})`);
    return sent.hash;
  }

  /** Sends an ordinary (non-contract) transaction of up to a few operations and waits for it. */
  async sendClassic(source: Keypair, operations: xdr.Operation[], label: string): Promise<string> {
    const account = await this.server.getAccount(source.publicKey());
    const builder = new TransactionBuilder(account, { fee: String(1000 * operations.length), networkPassphrase: this.network.passphrase }).setTimeout(60);
    for (const operation of operations) builder.addOperation(operation);
    const tx = builder.build();
    tx.sign(source);
    const sent = await this.server.sendTransaction(tx);
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new UserError(`${label} ${done.status} (${sent.hash})`);
    return sent.hash;
  }

  invoke(source: Keypair, contract: string, fn: string, args: xdr.ScVal[], options: SendOptions = {}): Promise<TxResult> {
    return this.send(source, Operation.invokeContractFunction({ contract, function: fn, args }), options);
  }

  /** The ledger entry for a key with the ledger it lives until, or undefined when it does not exist. */
  async entry(key: xdr.LedgerKey): Promise<{ liveUntil: number; value: xdr.LedgerEntryData } | undefined> {
    const found = await this.server.getLedgerEntries(key);
    const first = found.entries[0];
    if (!first) return undefined;
    return { liveUntil: first.liveUntilLedgerSeq ?? 0, value: first.val };
  }

  /** The longest a ledger entry may live from now, in ledgers, as the network is configured. */
  async maxEntryTtl(): Promise<number> {
    const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival }));
    const found = await this.entry(key);
    if (found?.value.type !== 'configSetting' || found.value.configSetting.type !== 'configSettingStateArchival') throw new UserError('The network did not report its archival settings.');
    return found.value.configSetting.stateArchivalSettings.maxEntryTtl;
  }

  /** The wasm hash a contract instance runs, as hex. Undefined for a built-in (asset) contract. */
  async wasmHashOf(contract: string): Promise<string | undefined> {
    const found = await this.entry(instanceKey(contract));
    if (found?.value.type !== 'contractData') return undefined;
    const value = found.value.contractData.val;
    if (value.type !== 'scvContractInstance') return undefined;
    const executable = value.instance.executable;
    return executable.type === 'contractExecutableWasm' ? executable.wasmHash.toString() : undefined;
  }

  async contractExists(id: string): Promise<boolean> {
    return (await this.entry(instanceKey(id))) !== undefined;
  }

  async codeExists(hash: Buffer): Promise<boolean> {
    return (await this.entry(codeKey(hash))) !== undefined;
  }
}

/** What the network charged, from the transaction result. Zero when the result cannot be read. */
export function feeChargedOf(result: xdr.TransactionResult | undefined): number {
  try {
    return result ? Number(result.feeCharged) : 0;
  } catch {
    return 0;
  }
}

export class SimulationError extends Error {
  readonly codes: number[];
  constructor(text: string) {
    super(text.split('\n')[0] ?? text);
    this.codes = contractErrors(text);
  }
}

export const instanceKey = (contract: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );

export const codeKey = (hash: Buffer): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

export const persistentKey = (contract: string, key: xdr.ScVal): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
