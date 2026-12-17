// The chain pipeline: reads, simulation, and the simulate-sign-send loop. Isomorphic (browser and Node): no node: imports.
// Anyone can sign through a `TxSource`; the fee ceilings and the entries that may be restored are fixed here, not by the caller.
import { Account, Address, Operation, SorobanDataBuilder, TransactionBuilder, hash, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Transaction } from '@stellar/stellar-sdk';
import { FailedOnChain, UserError, feeOverCap } from './errors.ts';
import { FEE_HARD_MAX, RESCUE_HARD_MAX, raisedBy, readRentStatus, rentFeeNote, rentSentence } from './rent.ts';
import type { RentStatus } from './rent.ts';
import { KNOWN } from './network.ts';
import { makeServer } from './rpc.ts';
import type { ChainNetwork } from './network.ts';

/** The account reads simulate as: the all-zero key, which nobody holds and which need not exist (a simulation takes any valid address). */
export const READER_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whoever pays for and signs a transaction as its source: a `Keypair` satisfies this, so does a throwaway key in a browser. */
export interface TxSource {
  publicKey(): string;
  /** Signs the 32 byte transaction hash. */
  sign(hash: Uint8Array): Uint8Array | Promise<Uint8Array>;
  /**
   * Optional: called with the final operation (authorization included) right before `sign`. A source that is only allowed to do some
   * things (the browser's throwaway) throws here for anything else, and nothing is signed.
   */
  approve?(operation: Operation.InvokeHostFunction): void;
}

/** The kinds of flow that have a fee ceiling. */
export type Flow = 'arming' | 'observation' | 'exit' | 'basic';

/**
 * The most a flow may cost, in stroops, at the storage price the numbers were measured at (`REFERENCE_RENT_PER_1KB`, Dec 17; notes/46).
 * Rent is almost all of every fee, and the network's price for it follows the size of its whole state, so `capFor` raises these in
 * proportion when the price is higher (never above `FEE_HARD_MAX`). An exit may cost up to 200M only after `exit_verdict` has returned 0.
 * `arming` is 1.5 times the dearest supply and arm measured (a brand new wallet, 14.1M); `basic` is a deployment, a plain transfer or a
 * read-sized call; every flow's measured cost and margin is pinned in `test/costs.test.ts`.
 */
export const FEE_CEILING = { arming: 21_500_000, observation: 2_000_000, exit: 2_000_000, basic: 2_000_000, exitAfterVerdict: 200_000_000 } as const;

/** The ceiling of a flow. For an exit, pass the verdict the policy returned for exactly this call: only 0 raises the ceiling. An unknown flow is an error, never "no ceiling". */
export function ceilingFor(flow: Flow, verdict?: number): number {
  const base = FEE_CEILING[flow as Flow] as number | undefined;
  if (base === undefined) throw new UserError(`Unknown flow ${String(flow)}: it has no fee ceiling.`);
  if (flow === 'exit' && verdict === 0) return FEE_CEILING.exitAfterVerdict;
  return base;
}

/** The contract call a host function makes, or undefined when it is not a contract invocation (an upload or a deployment). */
export function hostCallOf(func: xdr.HostFunction): { contract: string; fn: string; args: xdr.ScVal[] } | undefined {
  const invoke = (func as unknown as { type?: string; invokeContract?: xdr.InvokeContractArgs }).invokeContract;
  if (!invoke) return undefined;
  return { contract: Address.fromScAddress(invoke.contractAddress).toString(), fn: String(invoke.functionName), args: invoke.args };
}

/** The call an operation makes, or undefined when it is not a contract invocation. */
export function callOf(op: xdr.Operation): { contract: string; fn: string; args: xdr.ScVal[] } | undefined {
  const body = op.body as { type?: string; invokeHostFunctionOp?: { hostFunction?: xdr.HostFunction } };
  const func = body.type === 'invokeHostFunction' ? body.invokeHostFunctionOp?.hostFunction : undefined;
  return func ? hostCallOf(func) : undefined;
}

/** A key that names one call: the contract, the function and the hash of its arguments. */
export function callKey(contract: string, fn: string, args: xdr.ScVal[]): string {
  const bytes = args.map((arg) => arg.toXDR());
  const joined = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const part of bytes) {
    joined.set(part, at);
    at += part.length;
  }
  return `${contract}|${fn}|${Array.from(hash(joined), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * What a policy verdict of 0 buys: the higher exit ceiling, for exactly the call it was asked about. Made only from a verdict of 0
 * (`acceptedExit`), and `send` raises the ceiling only when the operation it sends is that very call. This guards against passing
 * the wrong number by mistake (an alarm of 0 is not a verdict of 0); it is not a defence against code that is already running as the user.
 */
export class ExitTicket {
  readonly key: string;
  private constructor(key: string) {
    this.key = key;
  }
  static accept(verdict: number, contract: string, fn: string, args: xdr.ScVal[]): ExitTicket {
    if (verdict !== 0) throw new UserError('Only a verdict of 0 makes an exit ticket.');
    return new ExitTicket(callKey(contract, fn, args));
  }
}

/** The most a send may cost: the flow's ceiling (never raised by `maxFee`), or `maxFee`, or the default. Refuses NaN, negative and infinite caps. */
export function capFor(options: Pick<SendOptions, 'flow' | 'maxFee' | 'ticket'>, op?: xdr.Operation, scale = 1): number {
  if (options.maxFee !== undefined && (!Number.isFinite(options.maxFee) || options.maxFee < 0)) throw new UserError(`The fee cap ${String(options.maxFee)} is not a usable number of stroops.`);
  if (options.flow === undefined) return options.maxFee ?? DEFAULT_MAX_FEE;
  const call = op ? callOf(op) : undefined;
  const ticketed = options.flow === 'exit' && options.ticket !== undefined && call !== undefined && callKey(call.contract, call.fn, call.args) === options.ticket.key;
  const base = ceilingFor(options.flow, ticketed ? 0 : undefined);
  // the ceilings follow the network's storage price (`scale` is 1 at the reference price or below), every one of them, the ticketed exit's too;
  // an exit is held to the rescue limit and never to the visitor limit
  const ceiling = raisedBy(base, scale, options.flow === 'exit' ? RESCUE_HARD_MAX : FEE_HARD_MAX);
  return Math.min(options.maxFee ?? ceiling, ceiling);
}

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

async function signTx(tx: Transaction, source: TxSource): Promise<void> {
  const signature = await source.sign(tx.hash());
  tx.addSignature(source.publicKey(), toBase64(signature));
}

/** Only entries of these contracts (their instances, storage and code hashes) may be restored for the caller. */
export function restoreOnly(contractIds: readonly string[], codeHashes: readonly string[] = []): (key: xdr.LedgerKey) => boolean {
  return (key) => {
    if (key.type === 'contractData') return contractIds.includes(Address.fromScAddress(key.contractData.contract).toString());
    if (key.type === 'contractCode') return codeHashes.includes(key.contractCode.hash.toString());
    return false;
  };
}

/**
 * The standard restore allow-list for a browser flow: the contracts the caller names (the wallet itself, the pool, the policy and so
 * on) and the one shared account code, which is the same wasm for every wallet. Nothing else is restored for the caller.
 */
export const standardRestore = (contractIds: readonly string[]): ((key: xdr.LedgerKey) => boolean) => restoreOnly(contractIds, [KNOWN.accountWasmHash]);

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
  /** A flow with a fee ceiling. The cap is then never above that ceiling, whatever `maxFee` says. */
  flow?: Flow;
  /** For an exit: the ticket made from a verdict of 0 for this very call (`acceptedExit`). Only it raises the exit ceiling. */
  ticket?: ExitTicket;
  /** When false, a failure on chain after a clean simulation is thrown as `FailedOnChain` instead of simulating again with the same signed entries (a passkey flow signs again). */
  retryOnChainFailure?: boolean;
  /** The most the whole transaction may cost, in stroops. */
  maxFee?: number;
  /** Entries a TTL extension or restore applies to. Only for those two operations. */
  footprint?: xdr.LedgerKey[];
  /** If given, an archived entry the transaction needs is restored only when this says it is ours; otherwise the call stops and names the problem. */
  allowRestore?: (key: xdr.LedgerKey) => boolean;
  quiet?: boolean;
  /** Called with the transaction hash as soon as the network has accepted the transaction, before it is waited for (a journal records it). */
  onSent?: (hash: string) => void;
  /**
   * Called with the hash of each transaction as soon as it is signed, BEFORE it is submitted. From this moment the transaction may reach
   * the network even if this process dies, so a journal that must know about every possible send writes it here.
   */
  onSigned?: (hash: string) => void;
  /** Called when the node answered that it did not take a transaction that `onSigned` announced (an error or "try again later"): that one will never land. */
  onUnsent?: (hash: string) => void;
}

const DEFAULT_MAX_FEE = 50_000_000;


/** Contract error numbers in a failure text, for example `Error(Contract, #9)` gives 9. */
export function contractErrors(text: string): number[] {
  return [...text.matchAll(/Error\(Contract, #(\d+)\)/g)].map((match) => Number(match[1]));
}

export class Chain {
  readonly network: ChainNetwork;
  readonly server: rpc.Server;
  protected readonly log: (message: string) => void;
  protected readonly pause: (ms: number) => Promise<void>;

  /** `log` is silent by default; scripts pass `console.log`. `server` and `pause` are for tests. */
  constructor(network: ChainNetwork, options: { server?: rpc.Server; log?: (message: string) => void; pause?: (ms: number) => Promise<void> } = {}) {
    this.network = network;
    this.server = options.server ?? makeServer(network.rpcUrls !== undefined && network.rpcUrls.length > 0 ? network.rpcUrls : [network.rpcUrl]);
    this.log = options.log ?? (() => {});
    this.pause = options.pause ?? sleep;
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  private rentCache: { at: number; status: RentStatus } | undefined;

  /** The network's storage price now (one request, kept for a minute), or undefined when it cannot be read. */
  async rentStatus(maxAgeMs = 60_000): Promise<RentStatus | undefined> {
    if (this.rentCache !== undefined && Date.now() - this.rentCache.at < maxAgeMs) return this.rentCache.status;
    try {
      const status = await readRentStatus(this.server);
      this.rentCache = { at: Date.now(), status };
      return status;
    } catch {
      return undefined;
    }
  }

  /**
   * The cap a flow gets when the simulated fee is over its static ceiling: the ceiling raised in proportion to the network's storage price
   * (see `capFor`). Read only when needed, so a flow under its ceiling costs no extra request. `note` is a plain sentence to add to a refusal.
   */
  async raisedCap(options: Pick<SendOptions, 'flow' | 'maxFee' | 'ticket'>, op?: xdr.Operation): Promise<{ cap: number; note: string; feeNote: string }> {
    const status = await this.rentStatus();
    if (status === undefined) return { cap: capFor(options, op), note: '', feeNote: '' };
    // the storage price is part of the story only once it is above the price the ceilings were set at by a visible margin
    const high = status.scale > 1.05;
    return { cap: capFor(options, op, status.scale), note: high ? rentSentence(status) : '', feeNote: high ? rentFeeNote(status) : '' };
  }

  /**
   * A fixed cap for a flow that has no ceiling of its own (the service's practice flows, the keeper's observations), raised with the storage price up to
   * `hardMax`. One cheap read, kept for a minute; an unreadable price leaves the base cap.
   */
  async scaledFee(base: number, hardMax: number): Promise<number> {
    const status = await this.rentStatus();
    return status === undefined ? base : raisedBy(base, status.scale, hardMax);
  }

  /** The scale the storage price gives the ceilings right now (1 when it cannot be read). */
  async rentScale(): Promise<number> {
    return (await this.rentStatus())?.scale ?? 1;
  }

  /** Funds a throwaway account (or contract address) from friendbot. */
  async friendbot(address: string): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      // a request that fails outright (offline, blocked) is retried like a refusal
      const response = await fetch(`${this.network.friendbotUrl}?addr=${encodeURIComponent(address)}`).catch(() => undefined);
      if (response?.ok) return;
      // friendbot refuses an account that already exists: nothing is left to do then
      if ((await this.xlmBalance(address).catch(() => undefined)) !== undefined) return;
      await this.pause(3000);
    }
    // one plain sentence for the visitor (the funding service may be down, or may have refused this network address for now); no address in it
    throw new UserError("The test network's funding service said no. Wait a minute and try again.");
  }

  /** Lumens of a classic account, or undefined when the account does not exist. */
  async xlmBalance(address: string): Promise<number | undefined> {
    try {
      return Number((await this.server.getAccountEntry(address)).balance) / 1e7;
    } catch (error) {
      // only "no such account" means undefined; a network or server error must not look like a missing account
      if (/not found|does not exist|no such/i.test(error instanceof Error ? error.message : String(error))) return undefined;
      throw error;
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
    // a read needs no funded account: an address that does not exist yet simulates with sequence 0
    const sequence = await this.server.getAccount(source).then((account) => account.sequenceNumber(), () => '0');
    const tx = this.build(source, sequence, op, '100');
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error, sim);
    return sim;
  }

  /**
   * Simulates one operation with one request: sequence 0 and no account lookup, as `source` (default: the all-zero key, which need not
   * exist). The network simulates as any valid address, so a read or a recording needs no account of ours. `simulate` is the general form.
   */
  async simulateDirect(op: xdr.Operation, source: string = READER_ADDRESS): Promise<rpc.Api.SimulateTransactionSuccessResponse | rpc.Api.SimulateTransactionRestoreResponse> {
    const sim = await this.server.simulateTransaction(this.build(source, '0', op, '100'));
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error, sim);
    return sim;
  }

  /** Reads a contract function with one request (see `simulateDirect`). For loops that read many times a ledger; `view` is the general form. */
  async read<T = unknown>(contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    const sim = await this.simulateDirect(Operation.invokeContractFunction({ contract, function: fn, args }));
    if (!('result' in sim) || !sim.result) throw new UserError(`${fn} on ${contract} returned nothing`);
    return scValToNative(sim.result.retval) as T;
  }

  /** Reads a contract function without sending anything. */
  async view<T = unknown>(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
    const sim = await this.simulate(source, Operation.invokeContractFunction({ contract, function: fn, args }));
    if (!('result' in sim) || !sim.result) throw new UserError(`${fn} on ${contract} returned nothing`);
    return scValToNative(sim.result.retval) as T;
  }

  /** Simulates, signs, sends and waits. Restores archived entries first when the simulation asks for it. */
  async send(source: TxSource, op: xdr.Operation, options: SendOptions = {}): Promise<TxResult> {
    let maxFee = capFor(options, op);
    let rentNote = '';
    // a flow with a ceiling restores nothing unless the caller names what is ours; any explicit cap also caps the restore
    const allowRestore = options.allowRestore ?? (options.flow ? () => false : undefined);
    const restoreCap = options.flow !== undefined || options.maxFee !== undefined ? maxFee : undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      const account = await this.server.getAccount(source.publicKey());
      const tx = this.build(source.publicKey(), account.sequenceNumber(), op, '100000', options.footprint);
      const sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error, sim);
      if (rpc.Api.isSimulationRestore(sim)) {
        const keys = sim.restorePreamble.transactionData.build().resources.footprint.readWrite;
        const foreign = allowRestore ? keys.filter((key) => !allowRestore(key)).length : 0;
        if (foreign > 0) throw new UserError(`${options.label ?? 'Transaction'} needs ${foreign} archived entries restored that are not ours; restoring them is someone else's to do. Nothing was sent.`);
        await this.restore(source, sim.restorePreamble, restoreCap);
        continue;
      }
      const prepared = rpc.assembleTransaction(tx, sim).build();
      if (Number(prepared.fee) > maxFee) {
        const raised = await this.raisedCap(options, op);
        if (raised.cap > maxFee) maxFee = raised.cap;
        rentNote = raised.note;
      }
      if (Number(prepared.fee) > maxFee) {
        const r = resourcesOf(sim.transactionData.build());
        // when the network's storage price is the reason, the visitor reads the one plain sentence and no numbers
        throw feeOverCap(options.label ?? 'Transaction', 'sent', Number(prepared.fee), maxFee, rentNote, ` (resource fee ${sim.minResourceFee}; ${r.instructions} instructions, ${r.readEntries} entries read, ${r.writeEntries} written, ${r.readBytes} bytes read from disk, ${r.writeBytes} bytes written)`);
      }
      // the operation as the transaction really carries it (authorization included), seen by the source before it signs
      const final = prepared.operations[0];
      // a source that restricts what it signs must see the operation; any other kind of operation is refused for such a source
      if (source.approve !== undefined) {
        if (final?.type !== 'invokeHostFunction') throw new UserError(`${options.label ?? 'Transaction'}: this source only signs contract calls.`);
        source.approve(final);
      }
      await signTx(prepared, source);
      const signedHash = Buffer.from(prepared.hash()).toString('hex');
      options.onSigned?.(signedHash);
      const sent = await this.server.sendTransaction(prepared);
      const rejection = String((sent.errorResult?.result as { type?: string } | undefined)?.type ?? 'unknown');
      if (sent.status === 'TRY_AGAIN_LATER' || sent.status === 'ERROR') options.onUnsent?.(signedHash);
      if (sent.status === 'TRY_AGAIN_LATER' || (sent.status === 'ERROR' && rejection === 'txBadSeq')) {
        lastError = new Error(`send ${sent.status} ${rejection}`);
        await this.pause(2500);
        continue;
      }
      if (sent.status === 'ERROR') throw new UserError(`${options.label ?? 'Transaction'} was rejected: ${rejection}`);
      options.onSent?.(sent.hash);
      const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
      if (done.status === rpc.Api.GetTransactionStatus.FAILED && options.retryOnChainFailure === false) throw new FailedOnChain(options.label ?? 'Transaction', sent.hash);
      if (done.status === rpc.Api.GetTransactionStatus.FAILED && attempt < 2) {
        // A transaction that simulated fine and then failed on chain usually met a price feed or market that closed a round in
        // between: what a read touches changes with the round, so the footprint the simulation chose no longer fits. Simulate again.
        lastError = new Error(`${options.label ?? 'Transaction'} failed on chain (${sent.hash}); simulating again`);
        this.log(`  ${options.label ?? 'Transaction'} failed on chain after a clean simulation (${sent.hash}); a feed may have moved to a new round. Simulating again.`);
        await this.pause(2500);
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
      if (!options.quiet && options.label) this.log(`  ${options.label}: tx ${sent.hash}, ${result.instructions} instructions, fee ${prepared.fee}`);
      return result;
    }
    throw new UserError(`${options.label ?? 'Transaction'} did not go through after several tries: ${String(lastError)}`);
  }

  /**
   * Simulates a read as `source` and, when it would touch archived entries, restores them first (the entries come
   * back with the TTL they had at archival plus the minimum). Returns whether anything was restored.
   */
  async restoreIfNeeded(source: TxSource, op: xdr.Operation, options: { allow?: (key: xdr.LedgerKey) => boolean; maxFee?: number } = {}): Promise<{ restored: boolean; hash?: string; skipped?: number }> {
    const account = await this.server.getAccount(source.publicKey());
    const sim = await this.server.simulateTransaction(this.build(source.publicKey(), account.sequenceNumber(), op, '100'));
    if (rpc.Api.isSimulationError(sim)) throw new SimulationError(sim.error, sim);
    if (!rpc.Api.isSimulationRestore(sim)) return { restored: false };
    // only entries the caller owns are restored; an archived entry of someone else's contract is reported, not written
    const keys = sim.restorePreamble.transactionData.build().resources.footprint.readWrite;
    const foreign = options.allow ? keys.filter((key) => !options.allow?.(key)).length : 0;
    if (foreign > 0) return { restored: false, skipped: foreign };
    return { restored: true, hash: await this.restore(source, sim.restorePreamble, options.maxFee) };
  }

  private async restore(source: TxSource, preamble: { minResourceFee: string; transactionData: { build(): xdr.SorobanTransactionData } }, maxFee?: number): Promise<string> {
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
    await signTx(tx, source);
    const sent = await this.server.sendTransaction(tx);
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new UserError(`Restoring archived entries failed (${sent.hash})`);
    return sent.hash;
  }

  /** Sends an ordinary (non-contract) transaction of up to a few operations and waits for it. */
  async sendClassic(source: TxSource, operations: xdr.Operation[], label: string): Promise<string> {
    if (source.approve !== undefined) throw new UserError(`${label}: this source only signs contract calls, not classic operations.`);
    const account = await this.server.getAccount(source.publicKey());
    const builder = new TransactionBuilder(account, { fee: String(1000 * operations.length), networkPassphrase: this.network.passphrase }).setTimeout(60);
    for (const operation of operations) builder.addOperation(operation);
    const tx = builder.build();
    await signTx(tx, source);
    const sent = await this.server.sendTransaction(tx);
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new UserError(`${label} ${done.status} (${sent.hash})`);
    return sent.hash;
  }

  invoke(source: TxSource, contract: string, fn: string, args: xdr.ScVal[], options: SendOptions = {}): Promise<TxResult> {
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

  async codeExists(hash: Uint8Array): Promise<boolean> {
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

/** The contract error codes in a simulation's diagnostic events, with the contract that raised each (a contract that passes an error on shows it too). */
function eventErrors(response: rpc.Api.SimulateTransactionResponse | undefined): Array<{ contract: string; code: number }> {
  const out: Array<{ contract: string; code: number }> = [];
  if (response === undefined) return out;
  try {
    for (const event of rpc.inspectDiagnosticEvents(response)) {
      const [name, error] = event.topics as unknown[];
      const raised = error as { type?: string; code?: number } | undefined;
      if (name === 'error' && event.contractId !== undefined && raised?.type === 'contract' && typeof raised.code === 'number') out.push({ contract: event.contractId, code: raised.code });
    }
  } catch {
    // events in a shape this does not know say nothing here
  }
  return out;
}

export class SimulationError extends Error {
  readonly codes: number[];
  /** The whole text the network gave. Only for working out which contract refused; it is never shown as is. */
  readonly detail: string;
  private readonly raised: Array<{ contract: string; code: number }>;
  constructor(text: string, response?: rpc.Api.SimulateTransactionResponse, raised?: Array<{ contract: string; code: number }>) {
    super(text.split('\n')[0] ?? text);
    this.codes = contractErrors(text);
    this.detail = text;
    this.raised = raised ?? eventErrors(response);
  }

  /** The error raised first (the innermost): the contract that actually refused, before others passed its error on. */
  firstError(): { contract: string; code: number } | undefined {
    return this.raised[0];
  }

  /** The error numbers that a named contract raised itself, from the simulation's diagnostic events. */
  codesFrom(contract: string): number[] {
    return this.raised.filter((raised) => raised.contract === contract).map((raised) => raised.code);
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

export const codeKey = (hash: Uint8Array): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: hash as never }));

export const persistentKey = (contract: string, key: xdr.ScVal): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
