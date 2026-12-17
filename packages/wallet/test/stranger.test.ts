import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Address, StrKey, contract, xdr } from '@stellar/stellar-sdk';
import { ExitTicket, FeeOverCap, UserError, buildExit } from '@astro/chain';
import type { Chain } from '@astro/chain';
import { countingSource, fakeChain } from '../../chain/test/fake.ts';
import { SmartWallet } from '../src/smart-wallet.ts';
import type { PasskeySigner } from '../src/signer.ts';
import { StrangerWallet } from '../src/stranger.ts';

const WALLET = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';
const POOL = StrKey.encodeContract(Buffer.alloc(32, 5));
const ASSET = StrKey.encodeContract(Buffer.alloc(32, 6));
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 8));

// the stand-in spec answers __check_auth with a marker per call so that the shape that reaches it can be compared
const seen: unknown[] = [];
const stubSpec = {
  funcArgsToScVals: (fn: string, args: unknown) => {
    seen.push(args);
    return fn === '__check_auth' ? [xdr.ScVal.scvVoid(), xdr.ScVal.scvVoid()] : [xdr.ScVal.scvVoid()];
  },
} as unknown as contract.Spec;

const entryFor = (who: string): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({ address: new Address(who).toScAddress(), nonce: 1n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(POOL).toScAddress(), functionName: 'submit', args: [] })),
      subInvocations: [],
    }),
  });

async function open(chain: Chain, checkCode = false): Promise<StrangerWallet> {
  return StrangerWallet.open(chain, WALLET, stubSpec, { checkCode });
}

/** The authorization entries of the transaction a chain was asked to send. */
function capture(chain: Chain): { auth: () => xdr.SorobanAuthorizationEntry[] } {
  let auth: xdr.SorobanAuthorizationEntry[] = [];
  const send = chain.send.bind(chain);
  chain.send = (async (source, operation, options) => {
    auth = (operation.body as { invokeHostFunctionOp: { auth: xdr.SorobanAuthorizationEntry[] } }).invokeHostFunctionOp.auth;
    return send(source, operation, options);
  }) as typeof chain.send;
  return { auth: () => auth };
}

test('a stranger has no way to sign: no signer, no key, no signing method', async () => {
  const { chain } = fakeChain({});
  const stranger = await open(chain);
  const names = [...Object.getOwnPropertyNames(stranger), ...Object.getOwnPropertyNames(Object.getPrototypeOf(stranger) as object)];
  assert.deepEqual(names.filter((name) => /sign|passkey|key|secret/i.test(name)), []);
});

test('the exit is signed with an empty signer list and the exit rule, the same entry the wallet makes for a call nobody signs', async () => {
  const strangerChain = fakeChain({ auth: () => [entryFor(WALLET)] });
  const strangerSent = capture(strangerChain.chain);
  seen.length = 0;
  const prepared = await (await open(strangerChain.chain)).prepareExit(countingSource(strangerChain.calls), { pool: POOL, asset: ASSET, amount: 5n, rule: 7, ledger: 1000 });
  await prepared.send();
  // the payload covers the expiry ledger, which the owner's path rounds up by a ledger for the time since it prepared; everything else is compared
  const shape = (): string => JSON.stringify(seen, (k, v) => (k === 'signature_payload' ? 'payload' : typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v));
  const strangerArgs = shape();
  assert.equal(strangerChain.calls.signs, 1, 'only the transaction source signs');

  class Same extends SmartWallet {
    constructor(chain: Chain) {
      super(chain, WALLET, stubSpec, { credentialId: new Uint8Array(), publicKey: new Uint8Array(), sign: async () => { throw new Error('a stranger must not sign'); } } as PasskeySigner);
    }
  }
  const ownerChain = fakeChain({ auth: () => [entryFor(WALLET)] });
  const ownerSent = capture(ownerChain.chain);
  seen.length = 0;
  const call = buildExit(WALLET, POOL, ASSET, 5n);
  await (await new Same(ownerChain.chain).prepareCall(countingSource(ownerChain.calls), call.contract, call.function, call.args, 7, false, { flow: 'exit' })).confirm();
  const ownerArgs = shape();
  // the same __check_auth shape went in: rule 7 for the one invocation, no signers
  assert.equal(strangerArgs, ownerArgs);
  assert.match(strangerArgs, /"context_rule_ids":\[7\]/);
  assert.match(strangerArgs, /"signers":\{\}/);
  const [a] = strangerSent.auth();
  const [b] = ownerSent.auth();
  assert.equal((a as xdr.SorobanAuthorizationEntry).rootInvocation.toXDR('hex'), (b as xdr.SorobanAuthorizationEntry).rootInvocation.toXDR('hex'));
});

test('rule 0, a negative rule and a zero amount are refused before anything is simulated', async () => {
  const { chain, calls } = fakeChain({});
  const stranger = await open(chain);
  for (const rule of [0, -1, 1.5]) await assert.rejects(stranger.prepareExit(countingSource(calls), { pool: POOL, asset: ASSET, amount: 5n, rule }), UserError);
  await assert.rejects(stranger.prepareExit(countingSource(calls), { pool: POOL, asset: ASSET, amount: 0n, rule: 1 }), UserError);
  assert.equal(calls.simulations, 0);
});

test('an authorization for any other address is refused: this class cannot sign for anyone else', async () => {
  const { chain, calls } = fakeChain({ auth: () => [entryFor(OTHER)] });
  await assert.rejects((await open(chain)).prepareExit(countingSource(calls), { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000 }), /not this wallet/);
  assert.equal(calls.sends, 0);
});

test('the exit ceiling holds, and only a ticket for exactly this exit raises it', async () => {
  const dear = { minResourceFee: '3000000', auth: () => [entryFor(WALLET)] };
  const { chain, calls } = fakeChain(dear);
  const source = countingSource(calls);
  await assert.rejects((await open(chain)).prepareExit(source, { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000 }), /above the cap of 2000000/);
  const call = buildExit(WALLET, POOL, ASSET, 5n);
  const ticket = ExitTicket.accept(0, call.contract, call.function, call.args);
  const prepared = await (await open(chain)).prepareExit(source, { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000, ticket });
  assert.equal(prepared.cap, 200_000_000);
  // a ticket for another amount does not apply
  const other = buildExit(WALLET, POOL, ASSET, 6n);
  const wrong = ExitTicket.accept(0, other.contract, other.function, other.args);
  await assert.rejects((await open(chain)).prepareExit(source, { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000, ticket: wrong }), /above the cap of 2000000/);
  assert.equal(calls.sends, 0);
});

test('above the storage target the exit ceiling follows the price, with and without a ticket, up to the rescue limit; past it the refusal is typed and plain', async () => {
  const rentAt = (percent: number) => {
    const price = percent <= 100 ? 10_000 : 10_000 + 27_000 * (percent / 100 - 1) * 5_000;
    return { perKb: price, percentOfTarget: percent, scale: Math.max(1, price / 5_800), stateBytes: 0, targetBytes: 0 };
  };
  const call = buildExit(WALLET, POOL, ASSET, 5n);
  const ticket = ExitTicket.accept(0, call.contract, call.function, call.args);
  // the ticketed ceiling is read against the price only once a fee passes the static 200M (at 101 percent a first exit does not fit it any more)
  // the model fee of a first exit at each price, plus its bid: 100 percent 2.0M, 100.1 percent 27.7M, 101 percent 258M
  for (const [percent, fee, cap, ticketCap] of [[100, 2_020_000, 3_448_276, 200_000_000], [100.1, 27_700_000, 50_000_000, 200_000_000], [101, 258_000_000, 468_000_000, 2_000_000_000]] as const) {
    const { chain, calls } = fakeChain({ minResourceFee: String(fee), auth: () => [entryFor(WALLET)] });
    (chain as unknown as { rentStatus: () => Promise<unknown> }).rentStatus = async () => rentAt(percent);
    const source = countingSource(calls);
    const plain = await (await open(chain)).prepareExit(source, { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000 });
    assert.ok(plain.cap >= fee && Math.abs(plain.cap - cap) < cap * 0.01, `${percent}: ordinary cap ${plain.cap}`);
    const ticketed = await (await open(chain)).prepareExit(source, { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000, ticket });
    assert.ok(Math.abs(ticketed.cap - ticketCap) < ticketCap * 0.01, `${percent}: ticketed cap ${ticketed.cap}`);
  }
  // 110 percent: 2.4 billion for a first exit, over the rescue limit with or without a ticket: refused, in one plain sentence for the visitor and the numbers in `detail`
  const { chain, calls } = fakeChain({ minResourceFee: '2400000000', auth: () => [entryFor(WALLET)] });
  (chain as unknown as { rentStatus: () => Promise<unknown> }).rentStatus = async () => rentAt(110);
  const error = await (await open(chain)).prepareExit(countingSource(calls), { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000, ticket }).then(() => undefined, (e: unknown) => e);
  assert.ok(error instanceof FeeOverCap);
  assert.equal(error.rent, true);
  assert.match(error.message, /storage is full, so this fee|storage is full, so anything that stores data/);
  assert.doesNotMatch(error.message, /\d{4,}/, 'no raw number for a visitor');
  assert.match(error.detail, /above the cap of 2000000000/);
  assert.equal(calls.sends, 0);
});

test('an address that does not run the standard account code is refused', async () => {
  const { chain } = fakeChain({});
  (chain as unknown as { wasmHashOf: () => Promise<string> }).wasmHashOf = async () => 'ab'.repeat(32);
  await assert.rejects(StrangerWallet.open(chain, WALLET, stubSpec), /not a wallet of the standard account code/);
});

test('onSent is told the hash before the exit is waited for', async () => {
  const { chain, calls } = fakeChain({ auth: () => [entryFor(WALLET)] });
  const told: string[] = [];
  const prepared = await (await open(chain)).prepareExit(countingSource(calls), { pool: POOL, asset: ASSET, amount: 5n, rule: 1, ledger: 1000, onSent: (hash) => told.push(hash) });
  const tx = await prepared.send();
  assert.deepEqual(told, [tx.hash]);
});
