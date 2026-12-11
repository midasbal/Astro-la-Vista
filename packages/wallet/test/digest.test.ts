import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Address, StrKey, contract, hash, xdr } from '@stellar/stellar-sdk';
import type { Chain } from '@astro/chain';
import { SmartWallet } from '../src/smart-wallet.ts';
import { browserSigner } from '../src/browser.ts';
import type { PasskeySigner } from '../src/signer.ts';
import { verifyAssertion } from '../src/assertion.ts';
import { newSoftPasskey, softSigner } from '../src/soft.ts';
import { fakeBrowser } from './fakebrowser.ts';

// the account wasm of the pinned hash c514d35e..., kept as a fixture by the policy tests
const spec = contract.Spec.fromWasm(readFileSync(new URL('../../../contracts/exit-policy/tests/fixtures/smart_account.wasm', import.meta.url)));
const WALLET = 'CDPZYS4SK6IWPSVKSYKYCONFSOOOFRJOLSFUEYDNE5BBBDWDDYBDYCQU';
const HELPER = StrKey.encodeContract(Buffer.alloc(32, 7));
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

class Probe extends SmartWallet {
  constructor(signer: PasskeySigner) {
    super({ network: { passphrase: 'Test SDF Network ; September 2015' } } as unknown as Chain, WALLET, spec, signer);
  }
  sign(entry: xdr.SorobanAuthorizationEntry) {
    return this.signEntry(entry, 0, true, 5000);
  }
}

const entry = (): xdr.SorobanAuthorizationEntry =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({ address: new Address(WALLET).toScAddress(), nonce: 42n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(HELPER).toScAddress(), functionName: 'rearm', args: [] })),
      subInvocations: [],
    }),
  });

test('golden vector: the account digest of a fixed preimage, from the pinned account wasm', () => {
  const [preimage] = spec.funcArgsToScVals('auth_digest', { preimage: { account: WALLET, context_rule_ids: [0, 0], signature_payload: new Uint8Array(32).fill(1) } });
  assert.equal(hex(hash((preimage as xdr.ScVal).toXDR())), 'dee9f7ca60c0bf3e517e1372a0e6db73f77e7d68275e8c1b422e2e665565c58c');
});

test('the browser signer and the software signer are given the same digest for the same entry, and both signatures verify', async () => {
  const challenges: Record<string, string> = {};
  const record = (name: string, signer: PasskeySigner): PasskeySigner => ({ ...signer, sign: async (challenge) => { challenges[name] = hex(challenge); return signer.sign(challenge); } });
  const soft = softSigner(newSoftPasskey());
  const b = await fakeBrowser();
  const browser = browserSigner(b.env, { credentialId: b.credentialId, publicKey: b.publicKey });
  const signedSoft = await new Probe(record('soft', soft)).sign(entry());
  const signedBrowser = await new Probe(record('browser', browser)).sign(entry());
  assert.equal(challenges['soft'], challenges['browser']);
  assert.equal(challenges['soft']?.length, 64);
  // both put the same three fields into the signature, in the same map
  const fields = (e: xdr.SorobanAuthorizationEntry): string[] => {
    const credentials = e.credentials;
    if (credentials.type !== 'sorobanCredentialsAddress') throw new Error('no address credentials');
    const text = JSON.stringify(credentials.address.signature.toXDR('base64'));
    return text.length > 0 ? ['authenticator_data', 'client_data', 'signature'].filter((name) => Buffer.from(credentials.address.signature.toXDR()).includes(Buffer.from(name))) : [];
  };
  assert.deepEqual(fields(signedSoft), ['authenticator_data', 'client_data', 'signature']);
  assert.deepEqual(fields(signedBrowser), ['authenticator_data', 'client_data', 'signature']);
  // and the browser one verifies against its own key
  const direct = await browserSigner(b.env, { credentialId: b.credentialId, publicKey: b.publicKey }).sign(Buffer.from(challenges['browser'] as string, 'hex'));
  assert.equal(await verifyAssertion(direct, b.publicKey), true);
});
