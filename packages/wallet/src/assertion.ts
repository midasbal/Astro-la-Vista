// Checking a WebAuthn assertion with WebCrypto, the way the chain's verifier will: the signature is over the authenticator data
// followed by the hash of the client data. Isomorphic (Node tests and browsers both have `crypto.subtle`).
import { toBase64Url } from './conversions.ts';

/** What a passkey returned for a challenge. The signature is the 64-byte compact one with a low s. */
export interface Assertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  signature: Uint8Array;
}

const sha256 = async (data: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', data as never));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;

/** The reasons an assertion is not acceptable; empty when it is. Does not check the signature (see `verifyAssertion`). */
export async function assertionProblems(assertion: Assertion, expected: { challenge: Uint8Array; rpId: string }): Promise<string[]> {
  const problems: string[] = [];
  const data = assertion.authenticatorData;
  if (data.length < 37) return ['the authenticator data is too short'];
  let client: { type?: unknown; challenge?: unknown };
  try {
    client = JSON.parse(new TextDecoder().decode(assertion.clientDataJSON)) as { type?: unknown; challenge?: unknown };
  } catch {
    return ['the client data is not JSON'];
  }
  if (client.type !== 'webauthn.get') problems.push('the client data is not for a sign-in');
  if (client.challenge !== toBase64Url(expected.challenge)) problems.push('the challenge does not match');
  if (!same(data.slice(0, 32), await sha256(new TextEncoder().encode(expected.rpId)))) problems.push('the passkey domain does not match');
  const flags = data[32] ?? 0;
  if ((flags & FLAG_UP) === 0) problems.push('user presence was not confirmed');
  if ((flags & FLAG_UV) === 0) problems.push('user verification was not confirmed');
  return problems;
}

/** True when the compact signature is a valid signature of `authenticatorData || sha256(clientDataJSON)` by the raw 65-byte public key. */
export async function verifyAssertion(assertion: Assertion, publicKey: Uint8Array): Promise<boolean> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('raw', publicKey as never, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  } catch {
    return false; // not a point on the curve
  }
  const message = new Uint8Array([...assertion.authenticatorData, ...(await sha256(assertion.clientDataJSON))]);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, assertion.signature as never, message as never);
}
