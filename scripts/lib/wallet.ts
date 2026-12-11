// The smart account lives in @astro/wallet. A SoftWallet is that wallet with a software passkey, which scripts and tests use.
import type { Keypair, contract } from '@stellar/stellar-sdk';
import { SmartWallet } from '@astro/wallet';
import type { PasskeySigner } from '@astro/wallet';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import type { PasskeyJwk, SoftPasskey } from '@astro/wallet/soft';
import type { Chain } from './chain.ts';

export type { WalletTx } from '@astro/wallet';
export { newSoftPasskey };
export type { PasskeyJwk, SoftPasskey };

export class SoftWallet extends SmartWallet {
  constructor(chain: Chain, address: string, spec: contract.Spec, signer: PasskeySigner) {
    super(chain, address, spec, signer);
  }

  /** The wallet's address follows from its credential, so creating it twice finds the first. */
  static async create(chain: Chain, deployer: Keypair, passkey: SoftPasskey): Promise<{ wallet: SoftWallet; created: boolean }> {
    const signer = softSigner(passkey);
    const { address, created, spec } = await SmartWallet.prepare(chain, deployer, signer);
    return { wallet: new SoftWallet(chain, address, spec, signer), created };
  }

  static async open(chain: Chain, address: string, passkey: SoftPasskey): Promise<SoftWallet> {
    return new SoftWallet(chain, address, await SmartWallet.loadSpec(chain), softSigner(passkey));
  }
}
