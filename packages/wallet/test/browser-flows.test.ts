import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Address, Keypair, Operation, StrKey, contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, KNOWN, SimulationError, UserError, deployerKeypair, i128, addr } from '@astro/chain';
import type { Chain, TxSource } from '@astro/chain';
import { checkRuleZero } from '../src/rule0.ts';
import { signerRecord, SmartWallet } from '../src/smart-wallet.ts';
import { MAX_FUNDING_STROOPS, Throwaway, planThrowaway, THROWAWAY_STORAGE_KEY } from '../src/throwaway.ts';
import { start, twoTap } from '../src/twotap.ts';
import { deployWallet, findWallet, fundWallet, resolveSignIn, preparePayment } from '../src/flows.ts';
import { browserSigner, createPasskey, signIn } from '../src/browser.ts';
import { fakeBrowser } from './fakebrowser.ts';

const wasm = readFileSync(new URL('../../../contracts/exit-policy/tests/fixtures/smart_account.wasm', import.meta.url));
const spec = contract.Spec.fromWasm(wasm);
const XLM = StrKey.encodeContract(Buffer.alloc(32, 5));
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 6));
const PASSPHRASE = 'Test SDF Network ; September 2015';

const ruleFor = (publicKey: Uint8Array, credentialId: Uint8Array, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  context_type: ['Default'],
  id: 0,
  name: 'multisig',
  policies: [],
  policy_ids: [],
  signer_ids: [0],
  signers: [['External', KNOWN.passkeyVerifier, Uint8Array.from([...publicKey, ...credentialId])]],
  valid_until: null,
  ...over,
});

const key = new Uint8Array(65).fill(9).map((v, i) => (i === 0 ? 4 : v));
const cred = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

test('rule 0: ours passes; another signer, a missing rule, extras, policies, expiry and a foreign verifier are refused', () => {
  assert.equal(checkRuleZero(ruleFor(key, cred), { publicKey: key, credentialId: cred }).ok, true);
  const refused = (rule: unknown, expected = { publicKey: key, credentialId: cred }): string => {
    const verdict = checkRuleZero(rule, expected);
    assert.equal(verdict.ok, false);
    return verdict.ok ? '' : verdict.reason;
  };
  assert.match(refused(undefined), /no first rule/);
  assert.match(refused(ruleFor(key.map((v, i) => (i === 5 ? 1 : v)), cred)), /different passkey/);
  assert.match(refused(ruleFor(key, cred.map((v, i) => (i === 0 ? 99 : v)))), /different credential/);
  assert.match(refused(ruleFor(key, cred, { signers: [] })), /exactly one signer/);
  assert.match(refused(ruleFor(key, cred, { signers: [['External', KNOWN.passkeyVerifier, Uint8Array.from([...key, ...cred])], ['Delegated', DEPLOYER_ADDRESS]] })), /exactly one signer/);
  assert.match(refused(ruleFor(key, cred, { signers: [['Delegated', DEPLOYER_ADDRESS]] })), /not a passkey signer/);
  assert.match(refused(ruleFor(key, cred, { signers: [['External', OTHER, Uint8Array.from([...key, ...cred])]] })), /verifier that is not ours/);
  assert.match(refused(ruleFor(key, cred, { policies: [OTHER] })), /policy/);
  assert.match(refused(ruleFor(key, cred, { valid_until: 123 })), /expires/);
  assert.match(refused(ruleFor(key, cred, { context_type: ['CallContract', OTHER] })), /not the default rule/);
  assert.match(refused(ruleFor(new Uint8Array(65).fill(3), cred), { publicKey: new Uint8Array(65).fill(3), credentialId: cred }), /wrong shape/);
});

// ---- a chain stand-in for the flows: records sends, answers views from a table

interface Stub {
  chain: Chain;
  sent: Array<{ source: string; op: xdr.Operation }>;
  exists: Set<string>;
  rules: Map<string, unknown>;
  /** The code hash at an address when it is not the account wasm. */
  code: Map<string, string>;
}

function stubChain(): Stub {
  const state: Stub = { chain: undefined as never, sent: [], exists: new Set(), rules: new Map(), code: new Map() };
  const deployerEntry = (): xdr.SorobanAuthorizationEntry =>
    new xdr.SorobanAuthorizationEntry({
      // the current network records the V2 kind of address credentials; the deployer's entry must be found and signed in that kind
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({ address: new Address(DEPLOYER_ADDRESS).toScAddress(), nonce: 7n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          new xdr.CreateContractArgsV2({ contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(DEPLOYER_ADDRESS).toScAddress(), salt: Buffer.alloc(32) })), executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32)), constructorArgs: [] }),
        ),
        subInvocations: [],
      }),
    });
  state.chain = {
    network: { passphrase: PASSPHRASE },
    server: { getContractWasmByHash: async () => wasm },
    contractExists: async (id: string) => state.exists.has(id),
    wasmHashOf: async (id: string) => (state.exists.has(id) ? (state.code.get(id) ?? KNOWN.accountWasmHash) : undefined),
    latestLedger: async () => 1000,
    simulate: async () => ({ minResourceFee: '1000', result: { auth: [deployerEntry()], retval: xdr.ScVal.scvVoid() } }),
    send: async (source: TxSource, op: xdr.Operation) => {
      state.sent.push({ source: source.publicKey(), op });
      return { hash: 'h', ledger: 1, returnValue: undefined, instructions: 0, resourceFee: 0, feeCharged: 0, resources: {} };
    },
    view: async (_viewer: string, contract: string, fn: string) => {
      if (fn !== 'get_context_rule') throw new Error(`unexpected view ${fn}`);
      return state.rules.get(contract) ?? (() => { throw new SimulationError('missing'); })();
    },
  } as unknown as Chain;
  return state;
}

const payerKey = Keypair.random();
const env = (chain: Chain) => ({ chain, payer: payerKey as TxSource, xlm: XLM });

test('deploying: the throwaway pays, the public deployer signs its own authorization, and rule 0 is read afterwards', async () => {
  const b = await fakeBrowser();
  const key2 = await createPasskey(b.env);
  const signer = browserSigner(b.env, key2);
  const stub = stubChain();
  const address = SmartWallet.addressFor(PASSPHRASE, DEPLOYER_ADDRESS, signer.credentialId);
  // after the send, the chain "has" the wallet with our signer in rule 0
  const send = stub.chain.send.bind(stub.chain) as unknown as (source: TxSource, op: xdr.Operation, o: unknown) => Promise<unknown>;
  stub.chain.send = (async (source: TxSource, op: xdr.Operation, o: unknown) => {
    const result = await send(source, op, o);
    stub.exists.add(address);
    stub.rules.set(address, ruleFor(signer.publicKey, signer.credentialId));
    return result;
  }) as unknown as typeof stub.chain.send;
  const made = await deployWallet(env(stub.chain), deployerKeypair(), signer);
  assert.equal(made.created, true);
  assert.equal(made.wallet.address, address);
  assert.equal(stub.sent.length, 1);
  assert.equal(stub.sent[0]?.source, payerKey.publicKey());
  const credentials = (stub.sent[0]?.op.body as unknown as { invokeHostFunctionOp: { auth: xdr.SorobanAuthorizationEntry[] } }).invokeHostFunctionOp.auth[0]?.credentials;
  assert.equal(credentials?.type, 'sorobanCredentialsAddressV2');
  // the deployer's entry now carries a signature (it was void)
  assert.notEqual(credentials?.type === 'sorobanCredentialsAddressV2' ? credentials.addressV2.signature.type : '', 'scvVoid');
});

test('an address someone else deployed first is refused, and nothing is sent or funded', async () => {
  const b = await fakeBrowser();
  const signer = browserSigner(b.env, await createPasskey(b.env));
  const stub = stubChain();
  const address = SmartWallet.addressFor(PASSPHRASE, DEPLOYER_ADDRESS, signer.credentialId);
  stub.exists.add(address);
  stub.rules.set(address, ruleFor(new Uint8Array(65).fill(2).map((v, i) => (i === 0 ? 4 : v)), signer.credentialId));
  await assert.rejects(deployWallet(env(stub.chain), deployerKeypair(), signer), (error) => error instanceof UserError && /different passkey/.test(error.message) && /nothing is funded/.test(error.message));
  assert.equal(stub.sent.length, 0);
});

test('an existing wallet of ours is found, not deployed again', async () => {
  const b = await fakeBrowser();
  const signer = browserSigner(b.env, await createPasskey(b.env));
  const stub = stubChain();
  const address = SmartWallet.addressFor(PASSPHRASE, DEPLOYER_ADDRESS, signer.credentialId);
  stub.exists.add(address);
  stub.rules.set(address, ruleFor(signer.publicKey, signer.credentialId));
  const found = await deployWallet(env(stub.chain), deployerKeypair(), signer);
  assert.deepEqual([found.created, stub.sent.length], [false, 0]);
});

test('sign-in: the credential derives the address, rule 0 must name it, and the assertion must verify against the key on chain', async () => {
  const b = await fakeBrowser();
  const key3 = await createPasskey(b.env);
  const stub = stubChain();
  const address = SmartWallet.addressFor(PASSPHRASE, DEPLOYER_ADDRESS, key3.credentialId);
  const result = await signIn(b.env);
  await assert.rejects(resolveSignIn(env(stub.chain), result), /no wallet for this passkey yet/);
  stub.exists.add(address);
  stub.rules.set(address, ruleFor(key3.publicKey, key3.credentialId));
  const resolved = await resolveSignIn(env(stub.chain), result);
  assert.equal(resolved.address, address);
  assert.deepEqual([...resolved.publicKey], [...key3.publicKey]);
  // a wallet at the address with someone else's key: refused
  stub.rules.set(address, ruleFor(new Uint8Array(65).fill(2).map((v, i) => (i === 0 ? 4 : v)), key3.credentialId));
  await assert.rejects(resolveSignIn(env(stub.chain), result), /different passkey|does not match/);
  // right key on chain but an assertion over another challenge
  stub.rules.set(address, ruleFor(key3.publicKey, key3.credentialId));
  await assert.rejects(resolveSignIn(env(stub.chain), { ...result, challenge: new Uint8Array(32) }), /challenge does not match/);
  // the signer record is the verifier and the key followed by the credential id
  assert.equal(signerRecord(browserSigner(b.env, key3)).values[1].length, 65 + key3.credentialId.length);
});

test('funding: only a small lumen transfer to a wallet; payments are capped, and the throwaway signs nothing else', async () => {
  const stub = stubChain();
  await assert.rejects(fundWallet(env(stub.chain), OTHER, 0n), UserError);
  await assert.rejects(fundWallet(env(stub.chain), OTHER, MAX_FUNDING_STROOPS + 1n), UserError);
  await assert.rejects(fundWallet(env(stub.chain), Keypair.random().publicKey(), 10n), /Only a wallet address/);
  const wallet = new (class extends SmartWallet { constructor() { super(stub.chain, OTHER, spec, undefined as never); } })();
  await assert.rejects(preparePayment(env(stub.chain), wallet, 'nonsense', 10n), /not a Stellar address/);
  await assert.rejects(preparePayment(env(stub.chain), wallet, OTHER, 10n), /cannot pay itself/);
  await assert.rejects(preparePayment(env(stub.chain), wallet, Keypair.random().publicKey(), 1_000n * 10_000_000n), UserError);
});

test('throwaway: plan, reuse and replace; and what it may sign', async () => {
  assert.equal(planThrowaway(false, undefined), 'create');
  assert.equal(planThrowaway(true, undefined), 'fund');
  assert.equal(planThrowaway(true, 49), 'replace');
  assert.equal(planThrowaway(true, 50), 'reuse');
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const funded: string[] = [];
  const balances = new Map<string, number>();
  const chain = { xlmBalance: async (a: string) => balances.get(a), friendbot: async (a: string) => void (funded.push(a), balances.set(a, 10_000)) } as unknown as Chain;
  const first = await Throwaway.open(storage, chain, XLM);
  assert.equal(funded.length, 1);
  assert.equal(store.get(THROWAWAY_STORAGE_KEY), first.keypair.secret());
  const again = await Throwaway.open(storage, chain, XLM);
  assert.equal(again.publicKey(), first.publicKey());
  assert.equal(funded.length, 1);
  balances.set(first.publicKey(), 10);
  const replaced = await Throwaway.open(storage, chain, XLM);
  assert.notEqual(replaced.publicKey(), first.publicKey());
  assert.equal(funded.length, 2);

  const me = replaced.publicKey();
  const transfer = (from: string, to: string, amount: bigint, source = false): Operation.InvokeHostFunction => {
    const func = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({ contractAddress: new Address(XLM).toScAddress(), functionName: 'transfer', args: [addr(from), addr(to), i128(amount)] }));
    const auth = source ? [new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(XLM).toScAddress(), functionName: 'transfer', args: [] })), subInvocations: [] }) })] : [];
    return { type: 'invokeHostFunction', func, auth } as Operation.InvokeHostFunction;
  };
  // allowed: the small funding transfer to a wallet; a wallet paying back to us (we only pay the fee)
  assert.doesNotThrow(() => replaced.approve(transfer(me, OTHER, 10n * 10_000_000n, true)));
  assert.doesNotThrow(() => replaced.approve(transfer(OTHER, me, 10n)));
  // refused: too much, to a plain account, from us to anyone but a wallet, and any other call that uses our own authority
  assert.throws(() => replaced.approve(transfer(me, OTHER, MAX_FUNDING_STROOPS + 1n, true)), UserError);
  assert.throws(() => replaced.approve(transfer(me, Keypair.random().publicKey(), 10n, true)), UserError);
  const other = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({ contractAddress: new Address(OTHER).toScAddress(), functionName: 'anything', args: [] }));
  const auth = [new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(OTHER).toScAddress(), functionName: 'anything', args: [] })), subInvocations: [] }) })];
  assert.throws(() => replaced.approve({ type: 'invokeHostFunction', func: other, auth } as Operation.InvokeHostFunction), /only pays fees/);
  // allowed: a call someone else authorizes, with the throwaway only as the source
  assert.doesNotThrow(() => replaced.approve({ type: 'invokeHostFunction', func: other, auth: [] } as Operation.InvokeHostFunction));
  assert.equal(typeof scValToNative, 'function');
});

test('the two-tap machine: confirm only after prepare, one confirm, retries add signatures and ask again', () => {
  const summary = { label: 'payment', fee: 500_000, cap: 2_000_000, prompts: 1 };
  let s = twoTap(start, { type: 'confirm' });
  assert.equal(s.step, 'idle');
  s = twoTap(twoTap(start, { type: 'prepare' }), { type: 'prepared', summary });
  assert.equal(s.step, 'ready');
  s = twoTap(s, { type: 'confirm' });
  assert.equal(s.step, 'confirming');
  assert.equal(twoTap(s, { type: 'confirm' }).step, 'confirming');
  assert.equal(twoTap(s, { type: 'prepare' }).step, 'confirming');
  const retry = twoTap(s, { type: 'retry', signatures: 1, hash: 'abcdef012345' });
  assert.equal(retry.step, 'preparing');
  assert.match((retry as { notice?: string }).notice ?? '', /passkey will ask again/);
  const again = twoTap(twoTap(retry, { type: 'prepared', summary }), { type: 'confirm' });
  assert.equal(again.step, 'confirming');
  const done = twoTap(again, { type: 'confirmed', hash: 'h', signatures: 1 });
  assert.deepEqual([done.step, done.signatures], ['done', 2]);
  assert.equal(twoTap(done, { type: 'confirmed', hash: 'x', signatures: 1 }).signatures, 2);
  assert.equal(twoTap(s, { type: 'reset' }).step, 'confirming');
  assert.equal(twoTap(twoTap(start, { type: 'prepare' }), { type: 'reset' }).step, 'idle');
  assert.equal(twoTap(s, { type: 'failed', message: 'no' }).step, 'failed');
  assert.equal(twoTap(done, { type: 'failed', message: 'late' }).step, 'done');
});

test('typed lumen amounts: plain decimals only, exact in stroops', async () => {
  const { parseLumens } = await import('../src/flows.ts');
  assert.equal(parseLumens('1'), 10_000_000n);
  assert.equal(parseLumens(' 0.5 '), 5_000_000n);
  assert.equal(parseLumens('12.3456789'), 123_456_789n);
  for (const bad of ['', '-1', '1e3', '0x10', 'NaN', '1.12345678', '1,5', '.5', '5.', '99999999999999', 'abc']) assert.throws(() => parseLumens(bad), UserError, bad);
});

test('a contract of someone else at our address is refused even when it answers rule 0 with our key', async () => {
  const b = await fakeBrowser();
  const signer = browserSigner(b.env, await createPasskey(b.env));
  const stub = stubChain();
  const address = SmartWallet.addressFor(PASSPHRASE, DEPLOYER_ADDRESS, signer.credentialId);
  stub.exists.add(address);
  stub.rules.set(address, ruleFor(signer.publicKey, signer.credentialId));
  stub.code.set(address, 'ab'.repeat(32));
  await assert.rejects(deployWallet(env(stub.chain), deployerKeypair(), signer), /not our wallet code/);
  assert.equal(stub.sent.length, 0);
  const result = await signIn(b.env);
  await assert.rejects(resolveSignIn(env(stub.chain), result), /not our wallet code/);
  await assert.rejects(SmartWallet.connect(stub.chain, address, signer), /not our wallet code/);
});

test('rule 0 that does not list its policies is not accepted', () => {
  const rule = ruleFor(key, cred) as Record<string, unknown>;
  delete rule['policies'];
  assert.equal(checkRuleZero(rule, { publicKey: key, credentialId: cred }).ok, false);
  const other = ruleFor(key, cred) as Record<string, unknown>;
  delete other['policy_ids'];
  assert.equal(checkRuleZero(other, { publicKey: key, credentialId: cred }).ok, false);
});

test('an authorization of the throwaway that covers more than the plain transfer is refused', async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const chain = { xlmBalance: async () => undefined, friendbot: async () => undefined } as unknown as Chain;
  const t = await Throwaway.open(storage, chain, XLM);
  const me = t.publicKey();
  const call = (fn: string, args: xdr.ScVal[]) => new xdr.InvokeContractArgs({ contractAddress: new Address(XLM).toScAddress(), functionName: fn, args });
  const entry = (sub: boolean) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call('transfer', [addr(me), addr(OTHER), i128(5n)])),
        subInvocations: sub ? [new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call('drain', [])), subInvocations: [] })] : [],
      }),
    });
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(call('transfer', [addr(me), addr(OTHER), i128(5n)]));
  assert.doesNotThrow(() => t.approve({ type: 'invokeHostFunction', func, auth: [entry(false)] } as Operation.InvokeHostFunction));
  assert.throws(() => t.approve({ type: 'invokeHostFunction', func, auth: [entry(true)] } as Operation.InvokeHostFunction), /nothing under it/);
  const extra = xdr.HostFunction.hostFunctionTypeInvokeContract(call('transfer', [addr(me), addr(OTHER), i128(5n), i128(1n)]));
  assert.throws(() => t.approve({ type: 'invokeHostFunction', func: extra, auth: [entry(false)] } as Operation.InvokeHostFunction), UserError);
});

test('two deployers: a wallet made under the earlier one signs in, a new wallet goes to the current one, a squatter at the new address hides nothing', async () => {
  const earlier = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();
  const current = DEPLOYER_ADDRESS;
  const deployers = [current, earlier];
  const b = await fakeBrowser();
  const key4 = await createPasskey(b.env);
  const stub = stubChain();
  const underEarlier = SmartWallet.addressFor(PASSPHRASE, earlier, key4.credentialId);
  const underCurrent = SmartWallet.addressFor(PASSPHRASE, current, key4.credentialId);
  assert.notEqual(underEarlier, underCurrent);
  const result = await signIn(b.env);
  // nothing anywhere: no wallet
  await assert.rejects(resolveSignIn({ ...env(stub.chain), deployers }, result), /no wallet for this passkey yet/);
  // only under the earlier deployer: found there
  stub.exists.add(underEarlier);
  stub.rules.set(underEarlier, ruleFor(key4.publicKey, key4.credentialId));
  assert.equal((await resolveSignIn({ ...env(stub.chain), deployers }, result)).address, underEarlier);
  // with one deployer in the list nothing is found there: behaviour as before the list existed
  await assert.rejects(resolveSignIn({ ...env(stub.chain), deployers: [current] }, result), /no wallet for this passkey yet/);
  // under both: the current one is used
  stub.exists.add(underCurrent);
  stub.rules.set(underCurrent, ruleFor(key4.publicKey, key4.credentialId));
  assert.equal((await findWallet({ ...env(stub.chain), deployers }, key4.credentialId)).address, underCurrent);
  // a wallet with another signer squatting the current address does not hide the owner's wallet under the earlier one
  stub.rules.set(underCurrent, ruleFor(new Uint8Array(65).fill(2).map((v, i) => (i === 0 ? 4 : v)), key4.credentialId));
  assert.equal((await resolveSignIn({ ...env(stub.chain), deployers }, result)).address, underEarlier);
  // and when only the squatter exists, the refusal is the squatter's, in words
  stub.exists.delete(underEarlier);
  stub.rules.delete(underEarlier);
  await assert.rejects(resolveSignIn({ ...env(stub.chain), deployers }, result), /does not match the wallet/);
  // a new wallet is always made under the current deployer (the first of the list)
  const fresh = await createPasskey(b.env);
  const stub2 = stubChain();
  const signer2 = browserSigner(b.env, fresh);
  const expected = SmartWallet.addressFor(PASSPHRASE, current, fresh.credentialId);
  const send2 = stub2.chain.send.bind(stub2.chain) as unknown as (source: TxSource, op: xdr.Operation, o: unknown) => Promise<unknown>;
  stub2.chain.send = (async (source: TxSource, op: xdr.Operation, o: unknown) => {
    const result = await send2(source, op, o);
    stub2.exists.add(expected);
    stub2.rules.set(expected, ruleFor(signer2.publicKey, signer2.credentialId));
    return result;
  }) as unknown as typeof stub2.chain.send;
  const made = await deployWallet(env(stub2.chain), deployerKeypair(), signer2);
  assert.equal(made.wallet.address, expected);
  assert.notEqual(made.wallet.address, SmartWallet.addressFor(PASSPHRASE, earlier, fresh.credentialId));
});
