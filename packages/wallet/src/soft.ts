// The software passkey: a P-256 key held in Node, for scripts and tests. It signs exactly as a real passkey does (WebAuthn assertion
// data over the challenge). Node only (node:crypto); the browser bundle must never import this file.
import { createPrivateKey, createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { PasskeySigner, PasskeySignature } from './signer.ts';

/** The private key of a software passkey, in JSON Web Key form. */
export interface PasskeyJwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
}

export interface SoftPasskey {
  jwk: PasskeyJwk;
  /** Hex. */
  credentialId: string;
}

export function newSoftPasskey(): SoftPasskey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { jwk: privateKey.export({ format: 'jwk' }), credentialId: randomBytes(16).toString('hex') };
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const RELYING_PARTY = 'example.test';
const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();

/** A `PasskeySigner` over a software passkey. */
export function softSigner(passkey: SoftPasskey): PasskeySigner {
  const key = createPrivateKey({ key: passkey.jwk, format: 'jwk' });
  const publicKey = Uint8Array.from(Buffer.concat([Buffer.from([4]), Buffer.from(passkey.jwk.x ?? '', 'base64url'), Buffer.from(passkey.jwk.y ?? '', 'base64url')]));
  return {
    credentialId: Uint8Array.from(Buffer.from(passkey.credentialId, 'hex')),
    publicKey,
    sign: async (challenge: Uint8Array): Promise<PasskeySignature> => {
      const authenticatorData = Buffer.concat([sha256(Buffer.from(RELYING_PARTY)), Buffer.from([0x05]), Buffer.alloc(4)]);
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: Buffer.from(challenge).toString('base64url'), origin: `https://${RELYING_PARTY}` }));
      const raw = sign('sha256', Buffer.concat([authenticatorData, sha256(clientData)]), { key, dsaEncoding: 'ieee-p1363' });
      let s = BigInt(`0x${raw.subarray(32).toString('hex')}`);
      if (s > P256_ORDER / 2n) s = P256_ORDER - s;
      const signature = Buffer.concat([raw.subarray(0, 32), Buffer.from(s.toString(16).padStart(64, '0'), 'hex')]);
      return { authenticatorData: Uint8Array.from(authenticatorData), clientDataJSON: Uint8Array.from(clientData), signature: Uint8Array.from(signature) };
    },
  };
}
