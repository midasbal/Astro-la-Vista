// What the wallet needs from a passkey, whether it lives in a browser or is a software key in a test.

/** What a passkey returns when it signs a 32-byte challenge. */
export interface PasskeySignature {
  /** WebAuthn authenticator data. */
  authenticatorData: Uint8Array;
  /** WebAuthn client data JSON, as bytes. */
  clientDataJSON: Uint8Array;
  /** The 64-byte compact signature (r then s), with s in the low half of the curve order. */
  signature: Uint8Array;
}

export interface PasskeySigner {
  /** The credential id. */
  credentialId: Uint8Array;
  /** The raw 65-byte uncompressed P-256 public key (0x04, x, y). */
  publicKey: Uint8Array;
  /** Signs the 32-byte digest as the WebAuthn challenge. */
  sign(challenge: Uint8Array): Promise<PasskeySignature>;
}
