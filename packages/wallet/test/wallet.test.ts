import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, Keypair, Networks, StrKey, contract, hash, xdr } from '@stellar/stellar-sdk';
import { ExitTicket, UserError } from '@astro/chain';
import type { Chain, StackConfig } from '@astro/chain';
import { countingSource, fakeChain } from '../../chain/test/fake.ts';
import { RetryNeeded, SmartWallet, signerRecord } from '../src/smart-wallet.ts';
import type { PasskeySigner } from '../src/signer.ts';
import { newSoftPasskey, softSigner } from '../src/soft.ts';

const WALLET = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';
const HELPER = StrKey.encodeContract(Buffer.alloc(32, 7));
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

test('golden vector: an existing wallet on chain has the address its deployer and credential id derive to', () => {
  // the fee payer deployed this wallet; its credential id is public (it is part of the signer record on chain)
  const credentialId = Uint8Array.from(Buffer.from('f95689b059a57f0d5d3dbc01ca0a1393', 'hex'));
  assert.equal(SmartWallet.addressFor(Networks.TESTNET, 'GDHAIQG7NOPEWMNFGE3JG3WISL5LI5LBUOQHMJV3FDVLFUKJ5QSEMN27', credentialId), WALLET);
});

test('the deployer decides the address: another deployer gives another wallet, the same one gives the same', () => {
  const id = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const a = Keypair.random().publicKey();
  assert.equal(SmartWallet.addressFor(Networks.TESTNET, a, id), SmartWallet.addressFor(Networks.TESTNET, a, id));
  assert.notEqual(SmartWallet.addressFor(Networks.TESTNET, a, id), SmartWallet.addressFor(Networks.TESTNET, Keypair.random().publicKey(), id));
});

test('the software signer signs the way a passkey does: flags, challenge, low s, and a signature WebCrypto accepts', async () => {
  const passkey = newSoftPasskey();
  const signer = softSigner(passkey);
  assert.equal(hex(signer.credentialId), passkey.credentialId);
  assert.equal(signer.publicKey.length, 65);
  assert.equal(signer.publicKey[0], 4);
  const challenge = hash(Buffer.from('digest'));
  const signed = await signer.sign(challenge);
  assert.equal(signed.authenticatorData[32], 0x05);
  const client = JSON.parse(new TextDecoder().decode(signed.clientDataJSON)) as { type: string; challenge: string };
  assert.equal(client.type, 'webauthn.get');
  assert.equal(client.challenge, Buffer.from(challenge).toString('base64url'));
  assert.equal(signed.signature.length, 64);
  const half = 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n;
  assert.ok(BigInt(`0x${hex(signed.signature.slice(32))}`) <= half);
  const key = await crypto.subtle.importKey('raw', signer.publicKey as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', signed.clientDataJSON as BufferSource));
  const message = new Uint8Array([...signed.authenticatorData, ...clientHash]);
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signed.signature as BufferSource, message), true);
});

test('the signer record is the verifier and the public key followed by the credential id', () => {
  const signer: PasskeySigner = { credentialId: Uint8Array.from([9, 9]), publicKey: Uint8Array.from([4, 1, 2]), sign: async () => { throw new Error('unused'); } };
  const record = signerRecord(signer);
  assert.equal(record.tag, 'External');
  assert.equal(record.values[0], 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F');
  assert.deepEqual([...record.values[1]], [4, 1, 2, 9, 9]);
});

// ---- the call loop, with a stand-in account spec and a fake chain

const stubSpec = {
  funcArgsToScVals: (fn: string) => (fn === '__check_auth' ? [xdr.ScVal.scvVoid(), xdr.ScVal.scvVoid()] : [xdr.ScVal.scvVoid()]),
} as unknown as contract.Spec;

class TestWallet extends SmartWallet {
  constructor(chain: Chain, signer: PasskeySigner) {
    super(chain, WALLET, stubSpec, signer);
  }
}

const walletEntry = (): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({ address: new Address(WALLET).toScAddress(), nonce: 1n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(HELPER).toScAddress(), functionName: 'rearm', args: [] })),
      subInvocations: [],
    }),
  });

function countingSigner(): { signer: PasskeySigner; count: () => number } {
  let signatures = 0;
  const inner = softSigner(newSoftPasskey());
  return { signer: { ...inner, sign: async (challenge) => { signatures += 1; return inner.sign(challenge); } }, count: () => signatures };
}

test('a call that is accepted the first time signs once', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()] });
  const { signer, count } = countingSigner();
  const tx = await new TestWallet(chain, signer).call(countingSource(calls), HELPER, 'rearm', [], 0, true);
  // each try is two simulations: one to record the authorization, one for the send itself
  assert.deepEqual([tx.passkeySignatures, count(), calls.simulations, calls.sends], [1, 1, 2, 1]);
});

test('a call that fails on chain after a clean simulation is simulated again and signed again: two signatures, two tries', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], polls: ['FAILED', 'SUCCESS'] });
  const { signer, count } = countingSigner();
  const tx = await new TestWallet(chain, signer).call(countingSource(calls), HELPER, 'rearm', [], 0, true, { label: 'rearm' });
  assert.equal(tx.passkeySignatures, 2);
  assert.equal(count(), 2);
  assert.deepEqual([calls.simulations, calls.sends], [4, 2]);
  assert.equal(tx.hash, 'h2');
});

test('a call that keeps failing on chain stops after three tries, with three signatures asked', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], polls: ['FAILED'] });
  const { signer, count } = countingSigner();
  await assert.rejects(new TestWallet(chain, signer).call(countingSource(calls), HELPER, 'rearm', [], 0, true), /failed on chain/);
  assert.deepEqual([count(), calls.sends], [3, 3]);
});

test('a stranger exit (no passkey) asks for no signature at all', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()] });
  const { signer, count } = countingSigner();
  const tx = await new TestWallet(chain, signer).call(countingSource(calls), HELPER, 'submit', [], 3, false);
  assert.deepEqual([tx.passkeySignatures, count()], [0, 0]);
});

test('an arming flow over its ceiling is refused before the passkey is asked, and nothing is sent', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], minResourceFee: '30000000' });
  const { signer, count } = countingSigner();
  await assert.rejects(new TestWallet(chain, signer).supplyAndArm(countingSource(calls), { helper: HELPER, pool: WALLET, asset: HELPER, amount: 5n, policy: WALLET, level: 0 }), UserError);
  assert.deepEqual([count(), calls.signs, calls.sends], [0, 0, 0]);
});

test('an arming flow cannot be given a higher cap than its ceiling', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], minResourceFee: '5000000' });
  const { signer } = countingSigner();
  const wallet = new TestWallet(chain, signer);
  const tx = await wallet.rearm(countingSource(calls), { helper: HELPER, oldRule: 1, pool: WALLET, asset: HELPER, policy: WALLET, level: 0 });
  assert.equal(tx.passkeySignatures, 1);
  const over = fakeChain({ auth: () => [walletEntry()], minResourceFee: '30000000' });
  await assert.rejects(new TestWallet(over.chain, signer).rearm(countingSource(over.calls), { helper: HELPER, oldRule: 1, pool: WALLET, asset: HELPER, policy: WALLET, level: 0 }, { maxFee: 500_000_000 }), UserError);
});

const params = (stack?: StackConfig) => ({ helper: HELPER, oldRule: 1, pool: WALLET, asset: HELPER, policy: WALLET, level: 0, ...(stack ? { stack } : {}) });

test('an arming flow keeps its ceiling whatever options the caller passes (no flow, another flow, a ticket)', async () => {
  for (const options of [{ flow: undefined }, { flow: 'exit' as const }, { flow: 'exit' as const, ticket: ExitTicket.accept(0, HELPER, 'rearm', []) }]) {
    const fake = fakeChain({ auth: () => [walletEntry()], minResourceFee: '30000000' });
    const { signer, count } = countingSigner();
    await assert.rejects(new TestWallet(fake.chain, signer).rearm(countingSource(fake.calls), params(), options as never), UserError);
    assert.deepEqual([count(), fake.calls.sends], [0, 0]);
  }
});

test('the early fee check counts the inclusion bid, so a fee just under the ceiling that would fail late is refused before the passkey is asked', async () => {
  const fake = fakeChain({ auth: () => [walletEntry()], minResourceFee: '21450000' });
  const { signer, count } = countingSigner();
  await assert.rejects(new TestWallet(fake.chain, signer).rearm(countingSource(fake.calls), params()), /Nothing was signed/);
  assert.equal(count(), 0);
});

test('a plain maxFee is also checked before the passkey is asked', async () => {
  const fake = fakeChain({ auth: () => [walletEntry()], minResourceFee: '3000000' });
  const { signer, count } = countingSigner();
  await assert.rejects(new TestWallet(fake.chain, signer).call(countingSource(fake.calls), HELPER, 'rearm', [], 0, true, { maxFee: 2_000_000 }), /Nothing was signed/);
  assert.equal(count(), 0);
});

test('a flow naming a stack refuses a contract of any other stack before anything is signed', async () => {
  const mine = Keypair.random().publicKey() && StrKey.encodeContract(Buffer.alloc(32, 9));
  const stack: StackConfig = { id: 'stack1', label: 'one', backstop: mine, pool: WALLET, policy: WALLET, helper: HELPER, assets: { X: HELPER }, reserves: [] };
  const fake = fakeChain({ auth: () => [walletEntry()] });
  const { signer, count } = countingSigner();
  const wallet = new TestWallet(fake.chain, signer);
  await wallet.rearm(countingSource(fake.calls), params(stack));
  const stranger = StrKey.encodeContract(Buffer.alloc(32, 3));
  await assert.rejects(wallet.rearm(countingSource(fake.calls), { ...params(stack), pool: stranger }), /not part of stack1/);
  await assert.rejects(wallet.rearm(countingSource(fake.calls), { ...params(stack), policy: stranger }), /not part of stack1/);
  await assert.rejects(wallet.supplyAndArm(countingSource(fake.calls), { helper: stranger, pool: WALLET, asset: HELPER, amount: 1n, policy: WALLET, level: 0, stack }), /not part of stack1/);
  assert.equal(count(), 1);
});

test('the signature on an authorization entry expires within a couple of minutes', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()] });
  const seen: number[] = [];
  const original = chain.send.bind(chain);
  chain.send = (async (source, operation, options) => {
    const body = operation.body as { invokeHostFunctionOp: { auth: xdr.SorobanAuthorizationEntry[] } };
    for (const entry of body.invokeHostFunctionOp.auth) {
      const credentials = entry.credentials;
      if (credentials.type === 'sorobanCredentialsAddress') seen.push(credentials.address.signatureExpirationLedger);
    }
    return original(source, operation, options);
  }) as typeof chain.send;
  const { signer } = countingSigner();
  await new TestWallet(chain, signer).call(countingSource(calls), HELPER, 'rearm', [], 0, true);
  // the fake ledger is at 1000; the window is 24 ledgers plus one for any time that passed between prepare and confirm (rounded up)
  assert.equal(seen.length, 1);
  assert.ok(seen[0] === 1024 || seen[0] === 1025, `expiry ${seen[0]}`);
});

test('prepare then confirm: nothing is signed at prepare, one prompt at confirm, and the prompt count is known beforehand', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], minResourceFee: '300000' });
  const { signer, count } = countingSigner();
  const prepared = await new TestWallet(chain, signer).prepareCall(countingSource(calls), HELPER, 'rearm', [], 0, true, { flow: 'basic', label: 'payment' });
  assert.deepEqual([prepared.prompts, count(), calls.signs, calls.sends], [1, 0, 0, 0]);
  assert.equal(prepared.fee, 400_000);
  assert.equal(prepared.cap, 2_000_000);
  const tx = await prepared.confirm();
  assert.deepEqual([tx.passkeySignatures, count(), calls.sends], [1, 1, 1]);
});

test('a prepared call that waited too long is refused before the passkey is asked', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()] });
  const { signer, count } = countingSigner();
  const prepared = await new TestWallet(chain, signer).prepareCall(countingSource(calls), HELPER, 'rearm', [], 0, true, { flow: 'basic' });
  const real = Date.now;
  Date.now = () => real() + 120_000;
  try {
    await assert.rejects(prepared.confirm(), /out of date/);
  } finally {
    Date.now = real;
  }
  assert.deepEqual([count(), calls.sends], [0, 0]);
});

test('a call the network refuses after a clean check is not retried by confirm: the page is told to prepare again, and the count of signatures is kept', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], polls: ['FAILED'] });
  const { signer, count } = countingSigner();
  const prepared = await new TestWallet(chain, signer).prepareCall(countingSource(calls), HELPER, 'rearm', [], 0, true, { flow: 'basic' });
  await assert.rejects(prepared.confirm(), (error) => error instanceof RetryNeeded && error.signatures === 1 && /passkey will ask again/.test(error.message));
  assert.deepEqual([count(), calls.sends], [1, 1]);
});

test('a call whose fee is over its ceiling is refused at prepare, before any passkey prompt', async () => {
  const { chain, calls } = fakeChain({ auth: () => [walletEntry()], minResourceFee: '2500000' });
  const { signer, count } = countingSigner();
  await assert.rejects(new TestWallet(chain, signer).prepareCall(countingSource(calls), HELPER, 'rearm', [], 0, true, { flow: 'basic' }), /Nothing was signed/);
  assert.equal(count(), 0);
});
