import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';
import { parseArgs } from '../fund-wallet.ts';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 3));

test('fund-wallet takes a wallet address on Stack 2 only, a known practice token, and a bounded whole amount', () => {
  assert.deepEqual(parseArgs([wallet, '--stack', '2']), { wallet, asset: 'PUSDC', amount: 1000n });
  assert.deepEqual(parseArgs(['--stack', '2', wallet, '--asset', 'PCOL', '--amount', '50']), { wallet, asset: 'PCOL', amount: 50n });
  assert.throws(() => parseArgs([wallet]), /--stack 2/);
  assert.throws(() => parseArgs([wallet, '--stack', '1']), /--stack 2/);
  assert.throws(() => parseArgs(['--stack', '2']), /contract address/);
  assert.throws(() => parseArgs([StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1)), '--stack', '2']), /contract address/);
  assert.throws(() => parseArgs([wallet, '--stack', '2', '--asset', 'PBLND']), /--asset is one of/);
  for (const bad of ['0', '-5', '1.5', '100001', 'abc', '']) assert.throws(() => parseArgs([wallet, '--stack', '2', '--amount', bad]), /--amount/, bad);
});
