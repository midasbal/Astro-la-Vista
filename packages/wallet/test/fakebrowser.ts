// A stand-in for `navigator.credentials` backed by WebCrypto, so the browser signer's pure parts run in Node.
import type { BrowserEnv } from '../src/browser.ts';
import { toBase64Url } from '../src/conversions.ts';

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const sha256 = async (data: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
const big = (bytes: Uint8Array): bigint => bytes.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);
const be = (value: bigint, length: number): Uint8Array => Uint8Array.from({ length }, (_, i) => Number((value >> BigInt(8 * (length - 1 - i))) & 0xffn));

/** A DER integer for a non-negative value. */
function derInt(value: bigint): number[] {
  let bytes = Array.from(be(value, 32));
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.slice(1);
  if ((bytes[0] ?? 0) >= 0x80) bytes = [0, ...bytes];
  return [0x02, bytes.length, ...bytes];
}

/** r and s as a DER sequence; `highS` flips s to its high twin, which a real authenticator produces about half the time. */
export function toDer(raw: Uint8Array, highS: boolean): Uint8Array {
  const r = big(raw.slice(0, 32));
  let s = big(raw.slice(32));
  if (highS && s <= N >> 1n) s = N - s;
  if (!highS && s > N >> 1n) s = N - s;
  const body = [...derInt(r), ...derInt(s)];
  return Uint8Array.from([0x30, body.length, ...body]);
}

export interface FakeOptions {
  host?: { protocol: string; hostname: string; port: string };
  /** Flags the authenticator reports: 0x05 is presence and verification. */
  flags?: number;
  highS?: boolean;
  /** Answer a get with a different credential id. */
  wrongCredential?: boolean;
  /** Mangle what the browser says the client data challenge was. */
  wrongChallenge?: boolean;
}

export async function fakeBrowser(options: FakeOptions = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const seen: { create: unknown[]; get: unknown[] } = { create: [], get: [] };
  const flags = options.flags ?? 0x05;
  const env: BrowserEnv = {
    location: options.host ?? { protocol: 'https:', hostname: 'astro-la-vista.vercel.app', port: '' },
    credentials: {
      create: (async (o: CredentialCreationOptions) => {
        seen.create.push(o);
        return {
          rawId: credentialId.buffer,
          response: {
            getPublicKey: () => spki.buffer,
            getPublicKeyAlgorithm: () => -7,
            getAuthenticatorData: () => Uint8Array.from([...new Uint8Array(32), flags, 0, 0, 0, 0]).buffer,
          },
        };
      }) as never,
      get: (async (o: CredentialRequestOptions) => {
        seen.get.push(o);
        const pk = o.publicKey as PublicKeyCredentialRequestOptions;
        const challenge = new Uint8Array(pk.challenge as ArrayBuffer);
        const authenticatorData = Uint8Array.from([...(await sha256(new TextEncoder().encode(pk.rpId ?? ''))), flags, 0, 0, 0, 1]);
        const clientData = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: options.wrongChallenge ? 'AAAA' : toBase64Url(challenge), origin: `https://${pk.rpId}` }));
        const message = new Uint8Array([...authenticatorData, ...(await sha256(clientData))]);
        const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, message as BufferSource));
        return {
          rawId: (options.wrongCredential ? crypto.getRandomValues(new Uint8Array(16)) : credentialId).buffer,
          response: { authenticatorData: authenticatorData.buffer, clientDataJSON: clientData.buffer, signature: toDer(signature, options.highS ?? false).buffer },
        };
      }) as never,
    },
    random: (length) => crypto.getRandomValues(new Uint8Array(length)),
  };
  return { env, publicKey: raw, credentialId, seen, jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
}
