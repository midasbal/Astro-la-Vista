// The browser passkey: WebAuthn create and get, with the options fixed here so a page cannot weaken them. Browser only
// (it needs `navigator.credentials`), but the browser API is injected (`BrowserEnv`), so the pure parts run in Node tests.
import { UserError } from '@astro/chain/errors';
import { rpIdFor } from '@astro/chain/host';
import type { HostLocation } from '@astro/chain/host';
import { assertionProblems, verifyAssertion, FLAG_UP, FLAG_UV } from './assertion.ts';
import type { Assertion } from './assertion.ts';
import { derToCompactLowS, spkiToRawKey } from './conversions.ts';
import type { PasskeySignature, PasskeySigner } from './signer.ts';

export * from './throwaway.ts';

/** The browser pieces the passkey code uses; tests pass fakes. */
export interface BrowserEnv {
  location: HostLocation;
  credentials: Pick<CredentialsContainer, 'create' | 'get'>;
  random(length: number): Uint8Array;
}

export const browserEnv = (): BrowserEnv => ({
  location: window.location,
  credentials: navigator.credentials,
  random: (length) => crypto.getRandomValues(new Uint8Array(length)),
});

/** How long a passkey prompt may stay open, in milliseconds. */
export const PROMPT_TIMEOUT_MS = 60_000;
export const APP_NAME = 'Astro la Vista';



/** The passkey domain of this page, or a refusal: the one place the browser code gets it from, and only from the host rule. */
export function passkeyDomain(env: BrowserEnv): string {
  const id = rpIdFor(env.location);
  if (id === undefined) throw new UserError('Passkeys are not allowed on this host. Open the official site to use your wallet.');
  return id;
}

/** The options for making a passkey: discoverable, user verification required, ES256 only, no attestation. Nothing is configurable. */
export function creationOptions(params: { rpId: string; userId: Uint8Array; challenge: Uint8Array; label: string }): PublicKeyCredentialCreationOptions {
  return {
    rp: { id: params.rpId, name: APP_NAME },
    user: { id: params.userId as BufferSource, name: params.label, displayName: params.label },
    challenge: params.challenge as BufferSource,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    timeout: PROMPT_TIMEOUT_MS,
  };
}

/** The options for a sign-in or a signature: user verification required; an allow list only when one credential must sign. */
export function requestOptions(params: { rpId: string; challenge: Uint8Array; credentialId?: Uint8Array }): PublicKeyCredentialRequestOptions {
  return {
    challenge: params.challenge as BufferSource,
    rpId: params.rpId,
    userVerification: 'required',
    timeout: PROMPT_TIMEOUT_MS,
    ...(params.credentialId !== undefined ? { allowCredentials: [{ type: 'public-key' as const, id: params.credentialId as BufferSource }] } : {}),
  };
}

/** Throws when options are weaker than the product allows. The builders cannot make such options; this is what stands between them and the browser. */
export function assertSafeOptions(options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions, rpId: string): void {
  const problems: string[] = [];
  if ('rp' in options) {
    if (options.rp.id !== rpId) problems.push('the passkey domain differs from the host rule');
    if (JSON.stringify(options.pubKeyCredParams) !== JSON.stringify([{ type: 'public-key', alg: -7 }])) problems.push('the algorithm is not ES256 alone');
    const selection = options.authenticatorSelection;
    if (selection?.userVerification !== 'required') problems.push('user verification is not required');
    if (selection?.residentKey !== 'required') problems.push('the passkey is not discoverable');
    if (options.attestation !== 'none') problems.push('attestation is not none');
  } else {
    if (options.rpId !== rpId) problems.push('the passkey domain differs from the host rule');
    if (options.userVerification !== 'required') problems.push('user verification is not required');
  }
  if (problems.length > 0) throw new UserError(`Refused to ask for a passkey: ${problems.join('; ')}.`);
}

/** Plain words for what a failed passkey prompt means. */
export function describePasskeyError(error: unknown): string {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError') return 'The passkey prompt was cancelled or timed out.';
  if (name === 'InvalidStateError') return 'This device already has a passkey for this site.';
  if (name === 'SecurityError') return 'The browser refused the passkey for this page address.';
  if (name === 'NotSupportedError') return 'This browser or device cannot make a passkey that meets the requirements (a discoverable key with user verification).';
  return error instanceof Error ? error.message : String(error);
}

const bytesOf = (buffer: ArrayBuffer): Uint8Array => new Uint8Array(buffer);

export interface NewPasskey {
  credentialId: Uint8Array;
  /** The raw 65-byte public key. */
  publicKey: Uint8Array;
}

/** Makes a passkey on this host. Refuses a passkey that cannot do user verification (the chain would refuse every signature it makes). */
export async function createPasskey(env: BrowserEnv, label = `${APP_NAME} wallet ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`): Promise<NewPasskey> {
  const rpId = passkeyDomain(env);
  const options = creationOptions({ rpId, userId: env.random(16), challenge: env.random(32), label });
  assertSafeOptions(options, rpId);
  const credential = (await env.credentials.create({ publicKey: options })) as PublicKeyCredential | null;
  if (credential === null) throw new UserError('No passkey was returned.');
  const response = credential.response as AuthenticatorAttestationResponse;
  const spki = response.getPublicKey();
  if (spki === null) throw new UserError('The browser did not return a public key for the passkey.');
  const algorithm = response.getPublicKeyAlgorithm?.();
  if (algorithm !== undefined && algorithm !== -7) throw new UserError('The passkey does not use the required signature algorithm (ES256).');
  const authData = response.getAuthenticatorData?.();
  if (authData !== undefined) {
    const flags = new Uint8Array(authData)[32] ?? 0;
    if ((flags & FLAG_UP) === 0 || (flags & FLAG_UV) === 0) throw new UserError('This passkey cannot confirm who is using it, so it cannot sign for a wallet. Use a device with a screen lock, Face ID, Touch ID, or a fingerprint.');
  }
  const credentialId = bytesOf(credential.rawId);
  if (credentialId.length === 0 || credentialId.length > 128) throw new UserError('The passkey has an unusable credential id.');
  return { credentialId, publicKey: spkiToRawKey(bytesOf(spki)) };
}

/** What a sign-in returns: which credential the user picked, and the assertion it made over our challenge. */
export interface SignInResult {
  credentialId: Uint8Array;
  challenge: Uint8Array;
  rpId: string;
  assertion: Assertion;
}

/** Asks the user to pick a passkey for this site (discoverable, no allow list) and sign a random challenge. */
export async function signIn(env: BrowserEnv): Promise<SignInResult> {
  const rpId = passkeyDomain(env);
  const challenge = env.random(32);
  const options = requestOptions({ rpId, challenge });
  assertSafeOptions(options, rpId);
  const credential = (await env.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
  if (credential === null) throw new UserError('No passkey was returned.');
  const response = credential.response as AuthenticatorAssertionResponse;
  const assertion: Assertion = { authenticatorData: bytesOf(response.authenticatorData), clientDataJSON: bytesOf(response.clientDataJSON), signature: derToCompactLowS(bytesOf(response.signature)) };
  return { credentialId: bytesOf(credential.rawId), challenge, rpId, assertion };
}

/** A `PasskeySigner` for one credential on this host. Every signature is checked here before it is handed on. */
export function browserSigner(env: BrowserEnv, key: NewPasskey): PasskeySigner {
  return {
    credentialId: key.credentialId,
    publicKey: key.publicKey,
    sign: async (challenge: Uint8Array): Promise<PasskeySignature> => {
      const rpId = passkeyDomain(env);
      const options = requestOptions({ rpId, challenge, credentialId: key.credentialId });
      assertSafeOptions(options, rpId);
      const credential = (await env.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
      if (credential === null) throw new UserError('No signature was returned.');
      const returned = bytesOf(credential.rawId);
      if (returned.length !== key.credentialId.length || returned.some((value, i) => value !== key.credentialId[i])) throw new UserError('A different passkey than this wallet\'s answered.');
      const response = credential.response as AuthenticatorAssertionResponse;
      const assertion: Assertion = { authenticatorData: bytesOf(response.authenticatorData), clientDataJSON: bytesOf(response.clientDataJSON), signature: derToCompactLowS(bytesOf(response.signature)) };
      const problems = await assertionProblems(assertion, { challenge, rpId });
      if (problems.length > 0) throw new UserError(`The passkey's answer was refused: ${problems.join('; ')}.`);
      if (!(await verifyAssertion(assertion, key.publicKey))) throw new UserError('The passkey\'s signature does not match this wallet\'s key.');
      return assertion;
    },
  };
}
