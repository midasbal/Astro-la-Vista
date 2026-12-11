// Pure conversions between what WebAuthn returns and what the on-chain verifier wants. No browser API is used here, so they
// run in Node tests with fixed vectors.

/** The order of the P-256 group. */
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = N >> 1n;

const toBig = (bytes: Uint8Array): bigint => bytes.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

function toBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if (rest !== 0n) throw new Error('The number does not fit in the given length.');
  return out;
}

/**
 * Reads the 65-byte uncompressed point (0x04, x, y) out of a DER SubjectPublicKeyInfo for a P-256 key, as `getPublicKey()` returns
 * it. The structure is fixed for this curve: a 26-byte header followed by the point.
 */
export function spkiToRawKey(spki: Uint8Array): Uint8Array {
  const header = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00];
  if (spki.length !== header.length + 65) throw new Error('The public key is not a P-256 SubjectPublicKeyInfo.');
  for (let i = 0; i < header.length; i++) if (spki[i] !== header[i]) throw new Error('The public key is not a P-256 SubjectPublicKeyInfo.');
  if (spki[header.length] !== 0x04) throw new Error('The public key is not an uncompressed point.');
  return spki.slice(header.length);
}

/** Reads one DER INTEGER at `at`; returns its value and where it ends. */
function readInteger(der: Uint8Array, at: number): { value: bigint; end: number } {
  if (der[at] !== 0x02) throw new Error('The signature is not a DER sequence of two integers.');
  const length = der[at + 1];
  if (length === undefined || length === 0 || length >= 0x80 || at + 2 + length > der.length) throw new Error('The signature has a bad length.');
  const body = der.slice(at + 2, at + 2 + length);
  if ((body[0] ?? 0) >= 0x80) throw new Error('The signature has a negative integer.');
  if (body.length > 1 && body[0] === 0 && (body[1] ?? 0) < 0x80) throw new Error('The signature has a non-minimal integer.');
  return { value: toBig(body), end: at + 2 + length };
}

/** Turns a DER ECDSA signature into 64 bytes (r then s), replacing a high s by n minus s, as the verifier requires. */
export function derToCompactLowS(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30 || der[1] === undefined || der[1] >= 0x80 || der[1] + 2 !== der.length) throw new Error('The signature is not a DER sequence of two integers.');
  const r = readInteger(der, 2);
  const s = readInteger(der, r.end);
  if (s.end !== der.length) throw new Error('The signature has trailing bytes.');
  if (r.value === 0n || s.value === 0n || r.value >= N || s.value >= N) throw new Error('The signature values are out of range.');
  const low = s.value > HALF_N ? N - s.value : s.value;
  const out = new Uint8Array(64);
  out.set(toBytes(r.value, 32), 0);
  out.set(toBytes(low, 32), 32);
  return out;
}

/** The lowercase hex of some bytes, for display. */
export const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Base64url without padding, as WebAuthn writes credential ids and challenges. */
export function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
