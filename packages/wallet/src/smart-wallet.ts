// A smart account (OpenZeppelin, deployed wasm) controlled by a passkey. It signs the way a browser passkey does: a WebAuthn
// assertion over the account's authorization digest. Which passkey signs is the `PasskeySigner`'s business; this class knows
// the account, its rules and the calls the product makes. Isomorphic: the software signer and the browser signer plug in alike.
import { Address, Operation, authorizeEntry, contract, hash, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { StackConfig } from '@astro/chain';
import { DEPLOYER_ADDRESS, FailedOnChain, KNOWN, UserError, addr, assertOwn, capFor, contractIdFor, feeOverCap, findExitRule, i128, standardRestore, struct, u32, walletSalt } from '@astro/chain';
import type { Chain, Flow, SendOptions, TxResult, TxSource } from '@astro/chain';
import type { PasskeySigner } from './signer.ts';
import { readRuleZero } from './rule0.ts';

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/**
 * The address an authorization entry is for, or undefined for the transaction's own account. Any kind of credentials this code does not
 * understand is refused: an entry left unsigned by mistake would fail later and say nothing useful now.
 */
export function holderOf(entry: xdr.SorobanAuthorizationEntry): string | undefined {
  const credentials = entry.credentials;
  if (credentials.type === 'sorobanCredentialsAddress') return Address.fromScAddress(credentials.address.address).toString();
  if (credentials.type === 'sorobanCredentialsAddressV2') return Address.fromScAddress(credentials.addressV2.address).toString();
  if (credentials.type === 'sorobanCredentialsSourceAccount') return undefined;
  throw new UserError('This call needs a kind of authorization this wallet does not handle. Nothing was signed.');
}

export const countInvocations = (invocation: xdr.SorobanAuthorizedInvocation): number => 1 + invocation.subInvocations.reduce((sum, sub) => sum + countInvocations(sub), 0);

export const hostFunction = (contractId: string, fn: string, args: xdr.ScVal[]): xdr.HostFunction =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: fn, args }));

/** The account's signer record for a passkey: the verifier contract and the key (the raw public key followed by the credential id). */
export function signerRecord(signer: PasskeySigner): { tag: 'External'; values: [string, Uint8Array] } {
  const key = new Uint8Array(signer.publicKey.length + signer.credentialId.length);
  key.set(signer.publicKey, 0);
  key.set(signer.credentialId, signer.publicKey.length);
  return { tag: 'External', values: [KNOWN.passkeyVerifier, key] };
}

/** A transaction the wallet authorized, with how many times the passkey signed for it (a retry signs again). */
export interface WalletTx extends TxResult {
  passkeySignatures: number;
}

/** Tries a call at most this many times when it fails on chain after a clean simulation; each try signs again. */
/** The bid the pipeline adds to the resource fee. */
export const INCLUSION_BID = 100_000;
/** How many ledgers (about five seconds each, so about two minutes) a passkey signature on an authorization entry stays valid. */
export const SIGNATURE_LEDGERS = 24;
/**
 * When the caller names a stack, the helper, pool, asset and policy must all be that stack's own: a pool of one stack with the policy
 * of the other is refused before anything is signed. (The browser flows always pass the stack.)
 */
function checkStack(stack: StackConfig | undefined, params: { helper?: string; pool: string; asset?: string; policy: string }): void {
  if (!stack) return;
  if (params.helper !== undefined) assertOwn(stack, params.helper, 'The batch helper');
  assertOwn(stack, params.pool, 'The pool');
  if (params.asset !== undefined) assertOwn(stack, params.asset, 'The asset');
  assertOwn(stack, params.policy, 'The policy');
}

const MAX_ATTEMPTS = 3;
/** A prepared call is signed within this many milliseconds, else it is prepared again (its simulation and ledger window go stale). */
export const PREPARED_MAX_AGE_MS = 90_000;

export interface DeployOptions {
  /** Who is the transaction source and pays; the deployer itself when absent. */
  payer?: TxSource;
  /** A flow with a fee ceiling for the deployment (the browser passes `basic`). */
  flow?: Flow;
}

/** Thrown by `PreparedCall.confirm` when the network refused a call that had simulated cleanly: prepare it again and ask again. */
export class RetryNeeded extends UserError {
  readonly hash: string;
  /** How many times the passkey signed for the attempt that failed. */
  readonly signatures: number;
  constructor(label: string, hash: string, signatures: number) {
    super(`${label} was refused by the network after a clean check (${hash}). Nothing changed. Check it again and confirm once more; the passkey will ask again.`);
    this.name = 'RetryNeeded';
    this.hash = hash;
    this.signatures = signatures;
  }
}

/**
 * The first of the two taps: the call has been simulated, its fee is known and under its ceiling, and nothing has been signed. The
 * second tap is `confirm()`, which goes straight to the passkey (no network read in between, so the browser still counts the tap
 * as the user's) and then sends.
 */
export interface PreparedCall {
  label: string;
  /** What the call will cost at least, in stroops, with the inclusion bid. */
  fee: number;
  /** The most it may cost, in stroops. */
  cap: number;
  /** How many passkey prompts confirming will show. */
  prompts: number;
  /** One plain sentence, set when the fee is above its usual limit because of the network's storage price. */
  note?: string;
  confirm(): Promise<WalletTx>;
}

export class SmartWallet {
  readonly address: string;
  protected readonly chain: Chain;
  protected readonly spec: contract.Spec;
  protected readonly signer: PasskeySigner;

  protected constructor(chain: Chain, address: string, spec: contract.Spec, signer: PasskeySigner) {
    this.chain = chain;
    this.address = address;
    this.spec = spec;
    this.signer = signer;
  }

  protected static async loadSpec(chain: Chain): Promise<contract.Spec> {
    return contract.Spec.fromWasm(await chain.server.getContractWasmByHash(KNOWN.accountWasmHash, 'hex'));
  }

  /** The address a passkey's wallet has under a deployer: it follows from the deployer and the credential id alone. */
  static addressFor(passphrase: string, deployer: string, credentialId: Uint8Array): string {
    return contractIdFor(passphrase, deployer, walletSalt(credentialId));
  }

  /**
   * Finds the wallet at its address, deploying it first when it does not exist. The deployer authorizes the deployment; `payer` (the
   * deployer itself unless another is named) is the transaction source and pays the fee. Either way, rule 0 of the wallet is read
   * afterwards and anything but exactly this passkey's signer is refused: an address someone else got to first is never used.
   */
  protected static async prepare(chain: Chain, deployer: TxSource, signer: PasskeySigner, options: DeployOptions = {}): Promise<{ address: string; created: boolean; spec: contract.Spec; hash?: string }> {
    const payer = options.payer ?? deployer;
    const spec = await this.loadSpec(chain);
    const salt = walletSalt(signer.credentialId);
    const address = contractIdFor(chain.network.passphrase, deployer.publicKey(), salt);
    const viewer = payer.publicKey();
    const ours = { publicKey: signer.publicKey, credentialId: signer.credentialId };
    const refuse = (reason: string): UserError => new UserError(`${reason} This wallet address is not used and nothing is funded.`);
    if (await chain.contractExists(address)) {
      const existing = await readRuleZero(chain, viewer, address, ours);
      if (!existing.ok) throw refuse(existing.reason);
      return { address, created: false, spec };
    }
    const constructorArgs = spec.funcArgsToScVals('__constructor', { signers: [signerRecord(signer)], policies: new Map() });
    const create = Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash: hexToBytes(KNOWN.accountWasmHash) as never, constructorArgs, salt: salt as never });
    const send: SendOptions = { label: 'deploy wallet', ...(options.flow ? { flow: options.flow, allowRestore: standardRestore([address]) } : {}) };
    let hash: string;
    if (payer.publicKey() === deployer.publicKey()) {
      hash = (await chain.send(payer, create, send)).hash;
    } else {
      // another account pays: the deployer's own authorization entry is recorded, signed with the deployer's key, and sent
      const body = create.body as unknown as { invokeHostFunctionOp: { hostFunction: xdr.HostFunction } };
      const func = body.invokeHostFunctionOp.hostFunction;
      const recorded = await chain.simulate(payer.publicKey(), Operation.invokeHostFunction({ func, auth: [] }));
      const until = (await chain.latestLedger()) + SIGNATURE_LEDGERS;
      const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
      const auth: xdr.SorobanAuthorizationEntry[] = [];
      for (const entry of entries) {
        const forDeployer = holderOf(entry) === deployer.publicKey();
        auth.push(forDeployer ? await authorizeEntry(entry, async (_preimage, payload) => deployer.sign(payload), until, chain.network.passphrase) : entry);
      }
      hash = (await chain.send(payer, Operation.invokeHostFunction({ func, auth }), send)).hash;
    }
    const made = await readRuleZero(chain, viewer, address, ours);
    if (!made.ok) throw refuse(made.reason);
    return { address, created: true, spec, hash };
  }

  static async deploy(chain: Chain, deployer: TxSource, signer: PasskeySigner, options: DeployOptions = {}): Promise<{ wallet: SmartWallet; created: boolean; hash?: string }> {
    const { address, created, spec, hash } = await this.prepare(chain, deployer, signer, options);
    return { wallet: new SmartWallet(chain, address, spec, signer), created, ...(hash !== undefined ? { hash } : {}) };
  }

  /** The wallet at an address, after reading its rule 0 and refusing unless the signer is exactly this passkey's. */
  static async connect(chain: Chain, address: string, signer: PasskeySigner, viewer: string = DEPLOYER_ADDRESS): Promise<SmartWallet> {
    const verdict = await readRuleZero(chain, viewer, address, { publicKey: signer.publicKey, credentialId: signer.credentialId });
    if (!verdict.ok) throw new UserError(verdict.reason);
    return new SmartWallet(chain, address, await this.loadSpec(chain), signer);
  }

  protected async signEntry(entry: xdr.SorobanAuthorizationEntry, rules: number | number[], withPasskey: boolean, until: number): Promise<xdr.SorobanAuthorizationEntry> {
    const ruleIds = Array.isArray(rules) ? rules : Array(countInvocations(entry.rootInvocation)).fill(rules);
    return authorizeEntry(
      entry,
      async (_preimage, payload) => {
        const signers = new Map<unknown, Uint8Array>();
        if (withPasskey) {
          const [preimage] = this.spec.funcArgsToScVals('auth_digest', { preimage: { account: this.address, context_rule_ids: ruleIds, signature_payload: payload } });
          const digest = hash((preimage as xdr.ScVal).toXDR());
          const signed = await this.signer.sign(digest);
          const field = (name: string, value: Uint8Array): xdr.ScMapEntry => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: xdr.ScVal.scvBytes(value as never) });
          const record = xdr.ScVal.scvMap([field('authenticator_data', signed.authenticatorData), field('client_data', signed.clientDataJSON), field('signature', signed.signature)]);
          signers.set(signerRecord(this.signer), record.toXDR());
        }
        const [, signatureScVal] = this.spec.funcArgsToScVals('__check_auth', { signature_payload: payload, signatures: { context_rule_ids: ruleIds, signers }, auth_contexts: [] });
        return { signatureScVal: signatureScVal as xdr.ScVal };
      },
      until,
      this.chain.network.passphrase,
    );
  }

  /**
   * Simulates a call the wallet authorizes and checks its fee against its cap, without signing anything (the first tap). The result's
   * `confirm()` signs and sends (the second tap). With `withPasskey` the passkey signs; without it nobody signs and the named rule alone
   * must allow the call (what a stranger sending an exit relies on). `rules` is one rule id for every context, or one id per context.
   */
  async prepareCall(source: TxSource, contractId: string, fn: string, args: xdr.ScVal[], rules: number | number[], withPasskey: boolean, options: SendOptions = {}): Promise<PreparedCall> {
    const func = hostFunction(contractId, fn, args);
    const label = options.label ?? 'Transaction';
    const recorded = await this.chain.simulate(source.publicKey(), Operation.invokeHostFunction({ func, auth: [] }));
    // a flow with a ceiling is refused before the passkey is asked for anything: the recorded fee is a floor of what the send will cost
    // (the send adds the 100,000 stroop inclusion bid to the resource fee, so the early check counts it too)
    const callOp = Operation.invokeHostFunction({ func, auth: [] });
    let cap = capFor(options, callOp);
    const fee = Number(recorded.minResourceFee) + INCLUSION_BID;
    let rentNote = '';
    let feeNote = '';
    if (fee > cap && options.flow !== undefined) {
      // the ceilings follow the network's storage price: read it only now that the static ceiling is not enough
      const raised = await this.chain.raisedCap(options, callOp);
      cap = Math.max(cap, raised.cap);
      rentNote = raised.note;
      feeNote = raised.feeNote;
    }
    if (fee > cap) throw feeOverCap(label, 'signed', fee, cap, rentNote);
    const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
    const ledger = await this.chain.latestLedger();
    const preparedAt = Date.now();
    const mine = (entry: xdr.SorobanAuthorizationEntry): boolean => holderOf(entry) === this.address;
    for (const entry of entries) holderOf(entry); // an unknown kind of entry is refused now, before anything is signed
    return {
      label,
      fee,
      cap,
      prompts: withPasskey ? entries.filter(mine).length : 0,
      ...(feeNote !== '' ? { note: feeNote } : {}),
      confirm: async (): Promise<WalletTx> => {
        const age = Date.now() - preparedAt;
        if (age > PREPARED_MAX_AGE_MS) throw new UserError(`${label} was prepared ${Math.round(age / 1000)} seconds ago and is out of date. Prepare it again.`);
        // short on purpose: an entry signed for an attempt that then fails on chain stays public, and must stop being usable soon
        const until = ledger + Math.ceil(Math.max(0, age) / 5000) + SIGNATURE_LEDGERS;
        let passkeySignatures = 0;
        const auth: xdr.SorobanAuthorizationEntry[] = [];
        for (const entry of entries) {
          const forWallet = mine(entry);
          if (forWallet && withPasskey) passkeySignatures += 1;
          auth.push(forWallet ? await this.signEntry(entry, rules, withPasskey, until) : entry);
        }
        try {
          const tx = await this.chain.send(source, Operation.invokeHostFunction({ func, auth }), { ...options, retryOnChainFailure: false });
          return { ...tx, passkeySignatures };
        } catch (error) {
          if (error instanceof FailedOnChain) throw new RetryNeeded(label, error.hash, passkeySignatures);
          throw error;
        }
      },
    };
  }

  /**
   * Sends a call the wallet authorizes in one go (prepare, then confirm at once; scripts and tests use this). A call that simulates
   * cleanly and then fails on chain is recorded again, signed again and sent again (up to three tries); the result counts every
   * passkey signature.
   */
  async call(source: TxSource, contractId: string, fn: string, args: xdr.ScVal[], rules: number | number[], withPasskey: boolean, options: SendOptions = {}): Promise<WalletTx> {
    let passkeySignatures = 0;
    for (let attempt = 1; ; attempt++) {
      const prepared = await this.prepareCall(source, contractId, fn, args, rules, withPasskey, options);
      try {
        const tx = await prepared.confirm();
        return { ...tx, passkeySignatures: passkeySignatures + tx.passkeySignatures };
      } catch (error) {
        if (!(error instanceof RetryNeeded) || attempt >= MAX_ATTEMPTS) throw error instanceof RetryNeeded ? new FailedOnChain(options.label ?? 'Transaction', error.hash) : error;
        passkeySignatures += error.signatures;
        // the footprint or the authorization the first simulation chose no longer fits: simulate again and sign again
      }
    }
  }

  /** Adds the exit rule: calls to `pool` with the policy installed and no signers. Returns the rule id. */
  async armExitRule(source: TxSource, params: { pool: string; supplied: string; level: number; policy: string; stack?: StackConfig }): Promise<{ rule: number; tx: WalletTx }> {
    checkStack(params.stack, { pool: params.pool, asset: params.supplied, policy: params.policy });
    const installParam = struct({ level: u32(params.level), pool: addr(params.pool), supplied: addr(params.supplied) });
    const args = this.spec.funcArgsToScVals('add_context_rule', {
      context_type: { tag: 'CallContract', values: [params.pool] },
      name: 'exit',
      valid_until: undefined,
      signers: [],
      policies: new Map([[params.policy, installParam]]),
    });
    const tx = await this.call(source, this.address, 'add_context_rule', args, 0, true, { label: 'arm exit rule' });
    const record = scValToNative(tx.returnValue as xdr.ScVal) as { id: number };
    return { rule: record.id, tx };
  }

  /** The id of the newest rule of the wallet that applies to calls to `pool` and has `policy` installed, or undefined. */
  findExitRule(viewer: string, pool: string, policy: string): Promise<number | undefined> {
    return findExitRule({ chain: this.chain, viewer }, this.address, pool, policy);
  }

  /** Supplies and arms in one transaction through the batch helper, with one passkey signature. Capped at the arming ceiling. */
  async supplyAndArm(source: TxSource, params: { helper: string; pool: string; asset: string; amount: bigint; policy: string; level: number; stack?: StackConfig }, options: SendOptions = {}): Promise<WalletTx> {
    checkStack(params.stack, params);
    const args = [addr(this.address), addr(params.pool), addr(params.asset), i128(params.amount), addr(params.policy), u32(params.level)];
    return this.call(source, params.helper, 'supply_and_arm', args, 0, true, { label: 'supply and arm (helper)', ...options, flow: 'arming' });
  }

  /** Removes the old exit rule and adds a new one in one transaction through the batch helper, with one passkey signature. Capped at the arming ceiling. */
  async rearm(source: TxSource, params: { helper: string; oldRule: number; pool: string; asset: string; policy: string; level: number; stack?: StackConfig }, options: SendOptions = {}): Promise<WalletTx> {
    checkStack(params.stack, params);
    const args = [addr(this.address), u32(params.oldRule), addr(params.pool), addr(params.asset), addr(params.policy), u32(params.level)];
    return this.call(source, params.helper, 'rearm', args, 0, true, { label: 're-arm (helper)', ...options, flow: 'arming' });
  }

  /** Removes one of the wallet's rules with the passkey. */
  async removeRule(source: TxSource, rule: number): Promise<WalletTx> {
    if (!Number.isInteger(rule) || rule <= 0) throw new UserError('Rule 0 is how the passkey signs for this wallet. It cannot be removed.');
    return this.call(source, this.address, 'remove_context_rule', [u32(rule)], 0, true, { label: `remove rule ${rule}` });
  }
}
