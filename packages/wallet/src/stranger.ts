// What anyone can do for a wallet without owning it: send the one exit its exit rule allows. There is no passkey, no key and no signing
// method here at all. The only thing that is "signed" is the wallet's own authorization entry, and it is signed with an empty signer
// list: the exit rule has no signers, so the policy contract alone decides. The call is fixed: a withdrawal from the armed pool, with
// the wallet as sender, spender and recipient (`buildExit`). The caller picks the pool, the asset, the amount and the rule, never the call.
import { Operation, authorizeEntry, contract, xdr } from '@stellar/stellar-sdk';
import { KNOWN, UserError, buildExit, capFor, standardRestore } from '@astro/chain';
import type { Chain, ExitTicket, SendOptions, TxResult, TxSource } from '@astro/chain';
import { INCLUSION_BID, SIGNATURE_LEDGERS, countInvocations, holderOf, hostFunction } from './smart-wallet.ts';

/** The first of the two steps of an exit: simulated, its fee known and under its ceiling, nothing sent. */
export interface PreparedExit {
  label: string;
  /** What the exit will cost at least, in stroops, with the inclusion bid. */
  fee: number;
  /** The most it may cost, in stroops. */
  cap: number;
  /** Signs the authorization (with no signature) and sends the exit. */
  send(): Promise<TxResult>;
}

export interface ExitParams {
  pool: string;
  asset: string;
  /** In the pool's units (stroops of the asset). */
  amount: bigint;
  /** The wallet's exit rule. Rule 0 is the owner's passkey rule and is refused: a stranger never uses it. */
  rule: number;
  /** From `acceptedExit`: raises the exit ceiling for exactly this call. */
  ticket?: ExitTicket;
  /** The ledger the caller last saw, so that no extra request is needed to find it. */
  ledger?: number;
  label?: string;
  /** Our own entries that may be restored (default: the wallet's own and the account code). */
  restorable?: readonly string[];
  /** Told the hash the moment the network accepts the transaction. */
  onSent?: (hash: string) => void;
  /** Told the hash of the signed transaction before it is submitted (see `SendOptions.onSigned`). */
  onSigned?: (hash: string) => void;
  /** Told when the node did not take a transaction that `onSigned` announced. */
  onUnsent?: (hash: string) => void;
}

export class StrangerWallet {
  readonly address: string;
  private readonly chain: Chain;
  private readonly spec: contract.Spec;

  private constructor(chain: Chain, address: string, spec: contract.Spec) {
    this.chain = chain;
    this.address = address;
    this.spec = spec;
  }

  /** The account code's interface, read once and shared by every wallet (all of them run the same code). */
  static async loadSpec(chain: Chain): Promise<contract.Spec> {
    return contract.Spec.fromWasm(await chain.server.getContractWasmByHash(KNOWN.accountWasmHash, 'hex'));
  }

  /** The wallet at an address. Refuses an address that does not run the standard account code. `spec` from `loadSpec`. */
  static async open(chain: Chain, address: string, spec: contract.Spec, options: { checkCode?: boolean } = {}): Promise<StrangerWallet> {
    if (options.checkCode !== false && (await chain.wasmHashOf(address)) !== KNOWN.accountWasmHash) throw new UserError(`${address} is not a wallet of the standard account code.`);
    return new StrangerWallet(chain, address, spec);
  }

  /** Simulates the exit (one request, no account lookup) and checks its fee against its ceiling. Nothing is sent. */
  async prepareExit(source: TxSource, params: ExitParams): Promise<PreparedExit> {
    if (!Number.isInteger(params.rule) || params.rule <= 0) throw new UserError('A stranger never uses rule 0, the owner\'s passkey rule.');
    if (params.amount <= 0n) throw new UserError('An exit needs an amount above zero.');
    const call = buildExit(this.address, params.pool, params.asset, params.amount);
    const func = hostFunction(call.contract, call.function, call.args);
    const label = params.label ?? 'exit';
    const recorded = await this.chain.simulateDirect(Operation.invokeHostFunction({ func, auth: [] }), source.publicKey());
    const options: SendOptions = {
      flow: 'exit',
      label,
      allowRestore: (key) => standardRestore([this.address, ...(params.restorable ?? [])])(key),
      // not retried inside the send: a failed exit is looked at again at the next ledger, with a fresh simulation, and counted once
      retryOnChainFailure: false,
      ...(params.ticket ? { ticket: params.ticket } : {}),
      ...(params.onSent ? { onSent: params.onSent } : {}),
      ...(params.onSigned ? { onSigned: params.onSigned } : {}),
      ...(params.onUnsent ? { onUnsent: params.onUnsent } : {}),
    };
    const callOp = Operation.invokeHostFunction({ func, auth: [] });
    let cap = capFor(options, callOp);
    const fee = Number(recorded.minResourceFee) + INCLUSION_BID;
    let rentNote = '';
    if (fee > cap && options.flow !== undefined) {
      const raised = await this.chain.raisedCap(options, callOp);
      cap = Math.max(cap, raised.cap);
      rentNote = raised.note;
    }
    if (fee > cap) throw new UserError(`${label} would cost at least ${fee} stroops, above the cap of ${cap}. Nothing was sent.${rentNote}`);
    const entries = 'result' in recorded && recorded.result ? recorded.result.auth : [];
    // an entry for any address but this wallet (or the transaction's own account) is something this class cannot sign: refuse it now
    for (const entry of entries) {
      const holder = holderOf(entry);
      if (holder !== undefined && holder !== this.address) throw new UserError(`${label} needs an authorization from ${holder}, which is not this wallet. Nothing was sent.`);
    }
    const ledger = params.ledger ?? (await this.chain.latestLedger());
    return {
      label,
      fee,
      cap,
      send: async (): Promise<TxResult> => {
        const until = ledger + SIGNATURE_LEDGERS;
        const auth = await Promise.all(entries.map((entry) => (holderOf(entry) === this.address ? this.authorize(entry, params.rule, until) : entry)));
        return this.chain.send(source, Operation.invokeHostFunction({ func, auth }), options);
      },
    };
  }

  /** The wallet's authorization entry for the exit rule, with no signature: the signer list is empty. */
  async authorize(entry: xdr.SorobanAuthorizationEntry, rule: number, until: number): Promise<xdr.SorobanAuthorizationEntry> {
    const ruleIds = Array(countInvocations(entry.rootInvocation)).fill(rule);
    return authorizeEntry(
      entry,
      async (_preimage, payload) => {
        const [, signatureScVal] = this.spec.funcArgsToScVals('__check_auth', { signature_payload: payload, signatures: { context_rule_ids: ruleIds, signers: new Map() }, auth_contexts: [] });
        return { signatureScVal: signatureScVal as xdr.ScVal };
      },
      until,
      this.chain.network.passphrase,
    );
  }
}
