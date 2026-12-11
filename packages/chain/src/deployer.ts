// The public deployer and the address a passkey wallet derives to.
//
// A wallet's address is a function of the deployer's address and the credential id alone: salt = sha256(credential id),
// address = hash of (network, deployer, salt). The deployer here is a public, deterministic key: its seed is the hash of the text
// below, so anyone can compute it, and it signs deployments only. It holds nothing of value. This round only derives
// addresses; nothing is funded or deployed with it.
import { Address, Keypair, StrKey, hash, xdr } from '@stellar/stellar-sdk';

export const DEPLOYER_SEED_TEXT = 'astro-la-vista wallet deployer v1';

/** The public deployer's keypair. Public by construction (see above); used by later rounds to sign deployments. */
export const deployerKeypair = (): Keypair => Keypair.fromRawEd25519Seed(hash(new TextEncoder().encode(DEPLOYER_SEED_TEXT)));

/** Its address, pinned: a test recomputes it from the seed text. */
export const DEPLOYER_ADDRESS = 'GBGYJFZTHJHLVZQ7FWUVU4BV5AREFA4VDX3GIMP7KGXEYKGTOWET6LZK';

export const walletSalt = (credentialId: Uint8Array): Uint8Array => hash(credentialId);

/** The contract id of a contract created by `deployer` with `salt` on the network with `passphrase`. */
export function contractIdFor(passphrase: string, deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(new TextEncoder().encode(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt })),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

/** The address a passkey with this credential id derives to under the public deployer. */
export function walletAddress(passphrase: string, credentialId: Uint8Array): string {
  if (credentialId.length === 0) throw new Error('A credential id is needed to derive an address.');
  return contractIdFor(passphrase, DEPLOYER_ADDRESS, walletSalt(credentialId));
}
