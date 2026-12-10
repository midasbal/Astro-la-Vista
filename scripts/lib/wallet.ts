// A smart account (OpenZeppelin, deployed wasm) controlled by a software passkey, for scripts and tests.
// It signs the way a browser passkey would: a WebAuthn assertion over the account's authorization digest.
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { Address, Operation, authorizeEntry, contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Keypair } from '@stellar/stellar-sdk';
import type { Chain, TxResult, SendOptions } from './chain.ts';
import { SimulationError, struct, u32, addr, i128 } from './chain.ts';
import { KNOWN } from './config.ts';
import { contractIdFor, sha256 } from './deploy.ts';

/** The private key of a software passkey, in JSON Web Key form. */
export interface PasskeyJwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
}

export interface SoftPasskey {
  jwk: PasskeyJwk;
  /** Hex. */
  credentialId: string;
}

export function newSoftPasskey(): SoftPasskey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { jwk: privateKey.export({ format: 'jwk' }), credentialId: randomBytes(16).toString('hex') };
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const RELYING_PARTY = 'example.test';

/** The account's signer record and a function that signs a 32 byte digest the way a passkey does. */
function passkeySigner(passkey: SoftPasskey): { signer: unknown; sign: (digest: Buffer) => Buffer } {
  const key = createPrivateKey({ key: passkey.jwk, format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(passkey.jwk.x ?? '', 'base64url'), Buffer.from(passkey.jwk.y ?? '', 'base64url')]);
  const signer = { tag: 'External', values: [KNOWN.passkeyVerifier, Buffer.concat([publicKey, Buffer.from(passkey.credentialId, 'hex')])] };
  const field = (name: string, value: Buffer): xdr.ScMapEntry => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: xdr.ScVal.scvBytes(value) });
  return {
    signer,
    sign: (digest) => {
      const authenticatorData = Buffer.concat([sha256(Buffer.from(RELYING_PARTY)), Buffer.from([0x05]), Buffer.alloc(4)]);
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: digest.toString('base64url'), origin: `https://${RELYING_PARTY}` }));
      const raw = sign('sha256', Buffer.concat([authenticatorData, sha256(clientData)]), { key, dsaEncoding: 'ieee-p1363' });
      let s = BigInt(`0x${raw.subarray(32).toString('hex')}`);
      if (s > P256_ORDER / 2n) s = P256_ORDER - s;
      const signature = Buffer.concat([raw.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]);
      return Buffer.from(
        xdr.ScVal.scvMap([field('authenticator_data', authenticatorData), field('client_data', clientData), field('signature', signature)]).toXDR(),
      );
    },
  };
}

const countInvocations = (invocation: xdr.SorobanAuthorizedInvocation): number =>
  1 + invocation.subInvocations.reduce((sum, sub) => sum + countInvocations(sub), 0);

const hostFunction = (contractId: string, fn: string, args: xdr.ScVal[]): xdr.HostFunction =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: fn, args }),
  );

/** A transaction the wallet authorized, with how many times the passkey signed for it. */
export interface WalletTx extends TxResult {
  passkeySignatures: number;
}

/** The wallet's rules that apply to calls to one pool and name one policy. */
export class SoftWallet {
  readonly address: string;
  private readonly chain: Chain;
  private readonly spec: contract.Spec;
  private readonly signer: ReturnType<typeof passkeySigner>;

  private constructor(chain: Chain, address: string, spec: contract.Spec, passkey: SoftPasskey) {
    this.chain = chain;
    this.address = address;
    this.spec = spec;
    this.signer = passkeySigner(passkey);
  }

  private static async loadSpec(chain: Chain): Promise<contract.Spec> {
    return contract.Spec.fromWasm(await chain.server.getContractWasmByHash(Buffer.from(KNOWN.accountWasmHash, 'hex')));
  }

  /** The wallet's address follows from its credential, so creating it twice finds the first. */
  static async create(chain: Chain, deployer: Keypair, passkey: SoftPasskey): Promise<{ wallet: SoftWallet; created: boolean }> {
    const spec = await SoftWallet.loadSpec(chain);
    const salt = sha256(Buffer.from(passkey.credentialId, 'hex'));
    const address = contractIdFor(chain.network.passphrase, deployer.publicKey(), salt);
    const wallet = new SoftWallet(chain, address, spec, passkey);
    if (await chain.contractExists(address)) return { wallet, created: false };
    const constructorArgs = spec.funcArgsToScVals('__constructor', { signers: [wallet.signer.signer], policies: new Map() });
    await chain.send(
      deployer,
      Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash: Buffer.from(KNOWN.accountWasmHash, 'hex'), constructorArgs, salt }),
      { label: 'deploy wallet' },
    );
    return { wallet, created: true };
  }

  static async open(chain: Chain, address: string, passkey: SoftPasskey): Promise<SoftWallet> {
    return new SoftWallet(chain, address, await SoftWallet.loadSpec(chain), passkey);
  }

  private async signEntry(entry: xdr.SorobanAuthorizationEntry, rules: number | number[], withPasskey: boolean, until: number): Promise<xdr.SorobanAuthorizationEntry> {
    const ruleIds = Array.isArray(rules) ? rules : Array(countInvocations(entry.rootInvocation)).fill(rules);
    return authorizeEntry(
      entry,
      async (_preimage, payload) => {
        const signers = new Map<unknown, Buffer>();
        if (withPasskey) {
          const [preimage] = this.spec.funcArgsToScVals('auth_digest', {
            preimage: { account: this.address, context_rule_ids: ruleIds, signature_payload: Buffer.from(payload) },
          });
          signers.set(this.signer.signer, this.signer.sign(sha256(Buffer.from((preimage as xdr.ScVal).toXDR()))));
        }
        const [, signatureScVal] = this.spec.funcArgsToScVals('__check_auth', {
          signature_payload: Buffer.from(payload),
          signatures: { context_rule_ids: ruleIds, signers },
          auth_contexts: [],
        });
        return { signatureScVal: signatureScVal as xdr.ScVal };
      },
      until,
      this.chain.network.passphrase,
    );
  }

  /**
   * Sends a call the wallet authorizes. With `withPasskey` the passkey signs; without it nobody signs
   * and the named rule alone must allow the call (what a stranger sending an exit relies on).
   * `rules` is one rule id for every context, or one id per context.
   */
  async call(
    source: Keypair,
    contractId: string,
    fn: string,
    args: xdr.ScVal[],
    rules: number | number[],
    withPasskey: boolean,
    options: SendOptions = {},
  ): Promise<WalletTx> {
    const func = hostFunction(contractId, fn, args);
    const recorded = await this.chain.simulate(source.publicKey(), Operation.invokeHostFunction({ func, auth: [] }));
    const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
    const until = (await this.chain.latestLedger()) + 100;
    const auth: xdr.SorobanAuthorizationEntry[] = [];
    let passkeySignatures = 0;
    for (const entry of entries) {
      const credentials = entry.credentials;
      const holder =
        credentials.type === 'sorobanCredentialsAddress'
          ? credentials.address
          : credentials.type === 'sorobanCredentialsAddressV2'
            ? credentials.addressV2
            : undefined;
      const forWallet = holder !== undefined && Address.fromScAddress(holder.address).toString() === this.address;
      if (forWallet && withPasskey) passkeySignatures += 1;
      auth.push(forWallet ? await this.signEntry(entry, rules, withPasskey, until) : entry);
    }
    const tx = await this.chain.send(source, Operation.invokeHostFunction({ func, auth }), options);
    return { ...tx, passkeySignatures };
  }

  /** Adds the exit rule: calls to `pool` with the policy installed and no signers. Returns the rule id. */
  async armExitRule(source: Keypair, params: { pool: string; supplied: string; level: number; policy: string }): Promise<{ rule: number; tx: WalletTx }> {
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

  /**
   * The id of the newest rule of the wallet that applies to calls to `pool` and has `policy` installed, or
   * undefined. Rule ids are never reused, so the newest is the one added last.
   */
  async findExitRule(viewer: string, pool: string, policy: string): Promise<number | undefined> {
    const count = await this.chain.view<number>(viewer, this.address, 'get_context_rules_count');
    let found: number | undefined;
    // ids only grow, so a few removed rules leave gaps; look a little past the live count
    for (let id = 0; id < count + 24; id++) {
      try {
        const rule = await this.chain.view<unknown>(viewer, this.address, 'get_context_rule', [u32(id)]);
        const text = JSON.stringify(rule, (_key, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
        if (text.includes(pool) && text.includes(policy)) found = id;
      } catch (error) {
        if (!(error instanceof SimulationError)) throw error;
      }
    }
    return found;
  }

  /** Supplies and arms in one transaction through the batch helper, with one passkey signature. */
  async supplyAndArm(
    source: Keypair,
    params: { helper: string; pool: string; asset: string; amount: bigint; policy: string; level: number },
    options: SendOptions = {},
  ): Promise<WalletTx> {
    const args = [addr(this.address), addr(params.pool), addr(params.asset), i128(params.amount), addr(params.policy), u32(params.level)];
    return this.call(source, params.helper, 'supply_and_arm', args, 0, true, { label: 'supply and arm (helper)', ...options });
  }

  /** Removes the old exit rule and adds a new one in one transaction through the batch helper, with one passkey signature. */
  async rearm(
    source: Keypair,
    params: { helper: string; oldRule: number; pool: string; asset: string; policy: string; level: number },
    options: SendOptions = {},
  ): Promise<WalletTx> {
    const args = [addr(this.address), u32(params.oldRule), addr(params.pool), addr(params.asset), addr(params.policy), u32(params.level)];
    return this.call(source, params.helper, 'rearm', args, 0, true, { label: 're-arm (helper)', ...options });
  }

  /** Removes one of the wallet's rules with the passkey. */
  async removeRule(source: Keypair, rule: number): Promise<WalletTx> {
    return this.call(source, this.address, 'remove_context_rule', [u32(rule)], 0, true, { label: `remove rule ${rule}` });
  }
}
