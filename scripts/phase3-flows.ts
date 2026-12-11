// The browser wallet's flows run in Node through the very same library functions the page calls, with the software passkey in place
// of the browser's: create (deploy through the public deployer, throwaway pays), refuse a taken address, read rule 0, fund, a signed
// payment, and sign-in by derivation. Every effect is asserted from chain reads. Testnet writes go only through its own throwaway
// account (funded by friendbot, as the browser's is), the public deployer, and the new wallet.
//
// Usage: node scripts/phase3-flows.ts
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, UserError, deployerKeypair, walletAddress } from '@astro/chain';
import { SmartWallet, addressOf, deployWallet, fundWallet, preparePayment, readRuleZero, resolveSignIn } from '@astro/wallet';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import { tokenBalance } from './lib/blend.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';

const UNIT = 10_000_000n;

function expect(condition: boolean, what: string): void {
  if (!condition) throw new UserError(`Check failed: ${what}`);
  say(`  ok: ${what}`);
}

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const xlm = Asset.native().contractId(network.passphrase);
  const deployer = deployerKeypair();
  expect(deployer.publicKey() === DEPLOYER_ADDRESS, 'the public deployer key is the one the library pins');
  if ((await chain.xlmBalance(DEPLOYER_ADDRESS)) === undefined) throw new UserError('The public deployer is not funded yet. Run scripts/fund-deployer.ts once.');

  step("The throwaway account (the browser's fee payer), funded by friendbot");
  const throwaway = Keypair.random();
  await chain.friendbot(throwaway.publicKey());
  const env = { chain, payer: throwaway, xlm };
  say(`  ${throwaway.publicKey()}`);

  step('Create: a software passkey, the derived address, and the deployment through the public deployer');
  const signer = softSigner(newSoftPasskey());
  const address = walletAddress(network.passphrase, signer.credentialId);
  expect(address === SmartWallet.addressFor(network.passphrase, DEPLOYER_ADDRESS, signer.credentialId), 'the address is the derivation under the public deployer');
  expect((await chain.contractExists(address)) === false, 'nothing exists at that address yet');
  const made = await deployWallet(env, deployer, signer);
  expect(made.created && made.wallet.address === address, 'the wallet was deployed at the derived address');
  say(`  deploy tx ${made.hash ?? 'none'}`);
  const rule = await readRuleZero(chain, throwaway.publicKey(), address, { publicKey: signer.publicKey, credentialId: signer.credentialId });
  expect(rule.ok, "rule 0 holds exactly this passkey's signer and nothing else");
  expect((await chain.view<number>(throwaway.publicKey(), address, 'get_context_rules_count')) === 1, 'the wallet has exactly one rule');

  step('A wallet address someone else got to first is refused before any funding');
  const intruder = softSigner(newSoftPasskey());
  const taken = { ...intruder, credentialId: signer.credentialId };
  let refused = '';
  try {
    await deployWallet(env, deployer, taken);
  } catch (error) {
    refused = error instanceof UserError ? error.message : String(error);
  }
  expect(/different passkey/.test(refused) && /nothing is funded/.test(refused), `an address with another signer is refused ("${refused.slice(0, 70)}...")`);

  step('Fund: the throwaway sends 20 lumens to the wallet (friendbot cannot fund a contract address)');
  const walletBefore = await tokenBalance(chain, throwaway.publicKey(), xlm, address);
  const funded = await fundWallet(env, address, 20n * UNIT);
  say(`  tx ${funded.hash}, fee charged ${funded.feeCharged}`);
  const walletAfterFund = await tokenBalance(chain, throwaway.publicKey(), xlm, address);
  expect(walletAfterFund - walletBefore === 20n * UNIT, 'the wallet holds exactly 20 more lumens');

  step('Pay: the wallet sends 5 lumens back to the throwaway, signed by the passkey (prepare, then confirm)');
  const throwawayBefore = await tokenBalance(chain, throwaway.publicKey(), xlm, throwaway.publicKey());
  const prepared = await preparePayment(env, made.wallet, throwaway.publicKey(), 5n * UNIT);
  say(`  prepared: at least ${prepared.fee} stroops of at most ${prepared.cap}, ${prepared.prompts} passkey prompt`);
  expect(prepared.prompts === 1 && prepared.fee <= prepared.cap, 'one passkey prompt and a fee under the ceiling');
  const paid = await prepared.confirm();
  say(`  tx ${paid.hash}, ${paid.passkeySignatures} passkey signature, fee charged ${paid.feeCharged}`);
  expect(paid.passkeySignatures === 1, 'exactly one passkey signature');
  const walletAfterPay = await tokenBalance(chain, throwaway.publicKey(), xlm, address);
  expect(walletAfterFund - walletAfterPay === 5n * UNIT, 'the wallet holds exactly 5 fewer lumens');
  const throwawayAfter = await tokenBalance(chain, throwaway.publicKey(), xlm, throwaway.publicKey());
  // the throwaway also paid the fee of this transaction, so it gained 5 lumens less the fee charged
  expect(throwawayAfter - throwawayBefore === 5n * UNIT - BigInt(paid.feeCharged), 'the throwaway received 5 lumens (less the fee it paid for the payment)');

  step('Sign in by derivation: only the credential id and a signed challenge, no stored state');
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const assertion = await signer.sign(challenge);
  const resolved = await resolveSignIn(env, { credentialId: signer.credentialId, challenge, rpId: 'example.test', assertion });
  expect(resolved.address === address && addressOf(chain, signer.credentialId) === address, 'the credential id alone leads to the same wallet');
  expect(resolved.publicKey.every((value, i) => value === signer.publicKey[i]), "the key read from rule 0 is the passkey's key");
  let strangerRefused = false;
  try {
    await resolveSignIn(env, { credentialId: Uint8Array.from(signer.credentialId).reverse(), challenge, rpId: 'example.test', assertion });
  } catch (error) {
    strangerRefused = error instanceof UserError;
  }
  expect(strangerRefused, 'a credential with no wallet is refused');

  say('\nphase3-flows: every effect was confirmed from chain reads.');
  say(`wallet ${address}\ndeploy tx ${made.hash}; fund tx ${funded.hash}; payment tx ${paid.hash}`);
}

if (import.meta.main) run(main);
