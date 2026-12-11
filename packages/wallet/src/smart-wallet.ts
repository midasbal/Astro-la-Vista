// A smart account (OpenZeppelin, deployed wasm) controlled by a passkey. It signs the way a browser passkey does: a WebAuthn
// assertion over the account's authorization digest. Which passkey signs is the `PasskeySigner`'s business; this class knows
// the account, its rules and the calls the product makes. Isomorphic: the software signer and the browser signer plug in alike.
import { Address, Operation, authorizeEntry, contract, hash, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { StackConfig } from '@astro/chain';
import { FailedOnChain, KNOWN, UserError, addr, assertOwn, capFor, contractIdFor, findExitRule, i128, struct, u32, walletSalt } from '@astro/chain';
import type { Chain, SendOptions, TxResult, TxSource } from '@astro/chain';
import type { PasskeySigner } from './signer.ts';

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

const countInvocations = (invocation: xdr.SorobanAuthorizedInvocation): number => 1 + invocation.subInvocations.reduce((sum, sub) => sum + countInvocations(sub), 0);

const hostFunction = (contractId: string, fn: string, args: xdr.ScVal[]): xdr.HostFunction =>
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
const INCLUSION_BID = 100_000;
/** How many ledgers (about five seconds each, so about two minutes) a passkey signature on an authorization entry stays valid. */
const SIGNATURE_LEDGERS = 24;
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

  /** Finds the wallet at its address, deploying it first when it does not exist. The deployer pays and signs the deployment. */
  protected static async prepare(chain: Chain, deployer: TxSource, signer: PasskeySigner): Promise<{ address: string; created: boolean; spec: contract.Spec }> {
    const spec = await SmartWallet.loadSpec(chain);
    const salt = walletSalt(signer.credentialId);
    const address = contractIdFor(chain.network.passphrase, deployer.publicKey(), salt);
    if (await chain.contractExists(address)) return { address, created: false, spec };
    const constructorArgs = spec.funcArgsToScVals('__constructor', { signers: [signerRecord(signer)], policies: new Map() });
    await chain.send(
      deployer,
      Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash: hexToBytes(KNOWN.accountWasmHash) as never, constructorArgs, salt: salt as never }),
      { label: 'deploy wallet' },
    );
    return { address, created: true, spec };
  }

  static async deploy(chain: Chain, deployer: TxSource, signer: PasskeySigner): Promise<{ wallet: SmartWallet; created: boolean }> {
    const { address, created, spec } = await SmartWallet.prepare(chain, deployer, signer);
    return { wallet: new SmartWallet(chain, address, spec, signer), created };
  }

  static async connect(chain: Chain, address: string, signer: PasskeySigner): Promise<SmartWallet> {
    return new SmartWallet(chain, address, await SmartWallet.loadSpec(chain), signer);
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
   * Sends a call the wallet authorizes. With `withPasskey` the passkey signs; without it nobody signs and the named rule alone must allow
   * the call (what a stranger sending an exit relies on). `rules` is one rule id for every context, or one id per context. A call that
   * simulates cleanly and then fails on chain is recorded again, signed again and sent again (up to three tries); the result counts every
   * passkey signature.
   */
  async call(source: TxSource, contractId: string, fn: string, args: xdr.ScVal[], rules: number | number[], withPasskey: boolean, options: SendOptions = {}): Promise<WalletTx> {
    const func = hostFunction(contractId, fn, args);
    let passkeySignatures = 0;
    for (let attempt = 1; ; attempt++) {
      const recorded = await this.chain.simulate(source.publicKey(), Operation.invokeHostFunction({ func, auth: [] }));
      // a flow with a ceiling is refused before the passkey is asked for anything: the recorded fee is a floor of what the send will cost
      // (the send adds the 100,000 stroop inclusion bid to the resource fee, so the early check counts it too)
      const ceiling = capFor(options, Operation.invokeHostFunction({ func, auth: [] }));
      if (Number(recorded.minResourceFee) + INCLUSION_BID > ceiling) throw new UserError(`${options.label ?? 'Transaction'} would cost at least ${Number(recorded.minResourceFee) + INCLUSION_BID} stroops, above the cap of ${ceiling}. Nothing was signed.`);
      const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
      // short on purpose: an entry signed for an attempt that then fails on chain stays public, and must stop being usable soon
      const until = (await this.chain.latestLedger()) + SIGNATURE_LEDGERS;
      const auth: xdr.SorobanAuthorizationEntry[] = [];
      for (const entry of entries) {
        const credentials = entry.credentials;
        const holder = credentials.type === 'sorobanCredentialsAddress' ? credentials.address : credentials.type === 'sorobanCredentialsAddressV2' ? credentials.addressV2 : undefined;
        const forWallet = holder !== undefined && Address.fromScAddress(holder.address).toString() === this.address;
        if (forWallet && withPasskey) passkeySignatures += 1;
        auth.push(forWallet ? await this.signEntry(entry, rules, withPasskey, until) : entry);
      }
      try {
        const tx = await this.chain.send(source, Operation.invokeHostFunction({ func, auth }), { ...options, retryOnChainFailure: false });
        return { ...tx, passkeySignatures };
      } catch (error) {
        if (!(error instanceof FailedOnChain) || attempt >= MAX_ATTEMPTS) throw error;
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
    return this.call(source, this.address, 'remove_context_rule', [u32(rule)], 0, true, { label: `remove rule ${rule}` });
  }
}
