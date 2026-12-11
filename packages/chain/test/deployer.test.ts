import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, Networks, hash } from '@stellar/stellar-sdk';
import { DEPLOYER_ADDRESS, DEPLOYER_SEED_TEXT, contractIdFor, deployerKeypair, walletAddress, walletSalt } from '../src/deployer.ts';

test('the pinned deployer address is the one the seed text derives', () => {
  assert.equal(deployerKeypair().publicKey(), DEPLOYER_ADDRESS);
  assert.equal(Keypair.fromRawEd25519Seed(hash(new TextEncoder().encode(DEPLOYER_SEED_TEXT))).publicKey(), DEPLOYER_ADDRESS);
});

test('wallet addresses are deterministic, distinct per credential id, and contract addresses', () => {
  const a = walletAddress(Networks.TESTNET, Uint8Array.from([1, 2, 3, 4]));
  assert.equal(a, walletAddress(Networks.TESTNET, Uint8Array.from([1, 2, 3, 4])));
  assert.notEqual(a, walletAddress(Networks.TESTNET, Uint8Array.from([1, 2, 3, 5])));
  assert.notEqual(a, walletAddress(Networks.PUBLIC, Uint8Array.from([1, 2, 3, 4])));
  assert.match(a, /^C[A-Z2-7]{55}$/);
});

test('an empty credential id has no address', () => {
  assert.throws(() => walletAddress(Networks.TESTNET, new Uint8Array()));
});

test('the derivation matches a wallet the scripts deployed (same formula, different deployer)', async () => {
  // scripts/lib/deploy.ts holds the formula the deployed wallets used; the library must agree with it for any deployer
  const { contractIdFor: scriptsFormula } = await import('../../../scripts/lib/deploy.ts');
  const salt = walletSalt(Uint8Array.from([9, 9, 9]));
  const other = Keypair.fromRawEd25519Seed(hash(new TextEncoder().encode('another key'))).publicKey();
  assert.equal(contractIdFor(Networks.TESTNET, other, salt), scriptsFormula(Networks.TESTNET, other, Buffer.from(salt)));
  assert.equal(contractIdFor(Networks.TESTNET, DEPLOYER_ADDRESS, salt), scriptsFormula(Networks.TESTNET, DEPLOYER_ADDRESS, Buffer.from(salt)));
});
