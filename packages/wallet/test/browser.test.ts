import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserError } from '@astro/chain';
import { assertSafeOptions, browserSigner, createPasskey, creationOptions, passkeyDomain, requestOptions, signIn } from '../src/browser.ts';
import { verifyAssertion } from '../src/assertion.ts';
import { fakeBrowser } from './fakebrowser.ts';

const RP = 'astro-la-vista.vercel.app';
const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);

test('creation options are fixed: discoverable, user verification required, ES256 only, no attestation, the rp id given', () => {
  const o = creationOptions({ rpId: RP, userId: bytes(16), challenge: bytes(32), label: 'x' });
  assert.equal(o.rp.id, RP);
  assert.deepEqual(o.pubKeyCredParams, [{ type: 'public-key', alg: -7 }]);
  assert.deepEqual(o.authenticatorSelection, { residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
  assert.equal(o.attestation, 'none');
  assert.doesNotThrow(() => assertSafeOptions(o, RP));
});

test('request options require user verification; a sign-in has no allow list and a signature has exactly one credential', () => {
  const signInOptions = requestOptions({ rpId: RP, challenge: bytes(32) });
  assert.equal(signInOptions.userVerification, 'required');
  assert.equal('allowCredentials' in signInOptions, false);
  const sign = requestOptions({ rpId: RP, challenge: bytes(32), credentialId: bytes(16) });
  assert.equal(sign.allowCredentials?.length, 1);
  assert.doesNotThrow(() => assertSafeOptions(sign, RP));
});

test('weakened options are refused before they reach the browser', () => {
  const good = creationOptions({ rpId: RP, userId: bytes(16), challenge: bytes(32), label: 'x' });
  const cases: Array<[string, () => void]> = [
    ['other rp id', () => assertSafeOptions({ ...good, rp: { id: 'evil.example', name: 'x' } }, RP)],
    ['extra algorithm', () => assertSafeOptions({ ...good, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }] }, RP)],
    ['uv preferred', () => assertSafeOptions({ ...good, authenticatorSelection: { ...good.authenticatorSelection, userVerification: 'preferred' } }, RP)],
    ['not discoverable', () => assertSafeOptions({ ...good, authenticatorSelection: { ...good.authenticatorSelection, residentKey: 'preferred' } }, RP)],
    ['attestation direct', () => assertSafeOptions({ ...good, attestation: 'direct' }, RP)],
    ['get uv discouraged', () => assertSafeOptions({ ...requestOptions({ rpId: RP, challenge: bytes(32) }), userVerification: 'discouraged' }, RP)],
    ['get other rp id', () => assertSafeOptions({ ...requestOptions({ rpId: RP, challenge: bytes(32) }), rpId: 'evil.example' }, RP)],
  ];
  for (const [name, run] of cases) assert.throws(run, UserError, name);
});

test('the passkey domain comes from the host rule, and other hosts get none', async () => {
  const ok = await fakeBrowser();
  assert.equal(passkeyDomain(ok.env), RP);
  for (const hostname of ['astro-la-vista-git-main.vercel.app', 'evil.example', 'localhost']) {
    const other = await fakeBrowser({ host: { protocol: 'https:', hostname, port: '' } });
    assert.throws(() => passkeyDomain(other.env), UserError, hostname);
    await assert.rejects(createPasskey(other.env), UserError);
    await assert.rejects(signIn(other.env), UserError);
    assert.deepEqual([other.seen.create.length, other.seen.get.length], [0, 0]);
  }
});

test('creating a passkey returns the raw key and credential id, and sends the safe options', async () => {
  const b = await fakeBrowser();
  const made = await createPasskey(b.env);
  assert.deepEqual([...made.publicKey], [...b.publicKey]);
  assert.deepEqual([...made.credentialId], [...b.credentialId]);
  assert.equal(made.publicKey.length, 65);
  assert.doesNotThrow(() => assertSafeOptions((b.seen.create[0] as { publicKey: PublicKeyCredentialCreationOptions }).publicKey, RP));
});

test('a passkey that cannot verify the user is refused at creation', async () => {
  const b = await fakeBrowser({ flags: 0x01 });
  await assert.rejects(createPasskey(b.env), /cannot confirm who is using it/);
});

test('the signer returns a compact low-s signature that verifies, also when the authenticator gave a high s', async () => {
  for (const highS of [false, true]) {
    const b = await fakeBrowser({ highS });
    const key = await createPasskey(b.env);
    const challenge = bytes(32);
    const signed = await browserSigner(b.env, key).sign(challenge);
    assert.equal(signed.signature.length, 64);
    const s = signed.signature.slice(32).reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);
    assert.ok(s <= 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n, 'low s');
    assert.equal(await verifyAssertion(signed, key.publicKey), true);
    assert.equal(signed.authenticatorData[32], 0x05);
    const get = (b.seen.get[0] as { publicKey: PublicKeyCredentialRequestOptions }).publicKey;
    assert.equal(get.allowCredentials?.length, 1);
  }
});

test('the signer refuses a different credential, a wrong challenge, a missing flag and a wrong key', async () => {
  const challenge = bytes(32);
  const mk = async (options: Parameters<typeof fakeBrowser>[0]) => {
    const b = await fakeBrowser(options);
    return browserSigner(b.env, { credentialId: b.credentialId, publicKey: b.publicKey });
  };
  await assert.rejects((await mk({ wrongCredential: true })).sign(challenge), /different passkey/);
  await assert.rejects((await mk({ wrongChallenge: true })).sign(challenge), /challenge does not match/);
  await assert.rejects((await mk({ flags: 0x01 })).sign(challenge), /user verification was not confirmed/);
  const b = await fakeBrowser();
  const other = await fakeBrowser();
  await assert.rejects(browserSigner(b.env, { credentialId: b.credentialId, publicKey: other.publicKey }).sign(challenge), /does not match this wallet/);
});

test('sign-in returns the credential the user picked with an assertion over our challenge, using no allow list', async () => {
  const b = await fakeBrowser();
  const result = await signIn(b.env);
  assert.deepEqual([...result.credentialId], [...b.credentialId]);
  assert.equal(result.rpId, RP);
  assert.equal(await verifyAssertion(result.assertion, b.publicKey), true);
  const get = (b.seen.get[0] as { publicKey: PublicKeyCredentialRequestOptions }).publicKey;
  assert.equal(get.allowCredentials, undefined);
  assert.equal(get.userVerification, 'required');
});
