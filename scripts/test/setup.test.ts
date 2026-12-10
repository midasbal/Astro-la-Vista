import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { ensureFunded } from '../lib/accounts.ts';
import type { Chain } from '../lib/chain.ts';
import { contractIdFor, contractSalt } from '../lib/deploy.ts';
import { FaucetUnavailable, checkFaucetTransaction, requestFaucetAllocation } from '../lib/faucet.ts';
import { UserError } from '../lib/log.ts';
import { readManifest, writeManifest } from '../lib/manifest.ts';
import type { Manifest } from '../lib/manifest.ts';

const manifest: Manifest = {
  network: 'testnet',
  passphrase: Networks.TESTNET,
  contracts: {},
};

test('S1: writing an unchanged manifest leaves the file alone and says so', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'manifest-')), 'testnet.json');
  assert.equal(writeManifest(manifest, file), true);
  const first = readFileSync(file, 'utf8');
  assert.equal(writeManifest(readManifest(file) as Manifest, file), false);
  assert.equal(readFileSync(file, 'utf8'), first);
});

test('S1: contract ids follow from the inputs, so a second run finds the first deployment', () => {
  const deployer = Keypair.random().publicKey();
  const salt = contractSalt('thing', Buffer.alloc(32, 1), []);
  assert.equal(contractIdFor(Networks.TESTNET, deployer, salt), contractIdFor(Networks.TESTNET, deployer, salt));
  const other = contractSalt('thing', Buffer.alloc(32, 2), []);
  assert.notEqual(contractIdFor(Networks.TESTNET, deployer, salt), contractIdFor(Networks.TESTNET, deployer, other));
});

test('S2: an unreachable faucet gives a clear message that says the rest is usable', async () => {
  const server = createServer((_req, res) => res.writeHead(503).end('down'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const chain = { network: { faucetUrl: `http://127.0.0.1:${port}`, passphrase: Networks.TESTNET } } as unknown as Chain;
  try {
    await assert.rejects(requestFaucetAllocation(chain, Keypair.random()), (error: Error) => {
      assert.ok(error instanceof FaucetUnavailable);
      assert.match(error.message, /faucet could not be reached/);
      assert.match(error.message, /Everything else is set up and usable/);
      return true;
    });
  } finally {
    server.close();
  }
});

test('S2: a faucet that is not listening at all is reported the same way', async () => {
  const chain = { network: { faucetUrl: 'http://127.0.0.1:9', passphrase: Networks.TESTNET } } as unknown as Chain;
  await assert.rejects(requestFaucetAllocation(chain, Keypair.random()), FaucetUnavailable);
});

test('the faucet transaction is only signed when the account authorizes nothing but its own trustlines', () => {
  const account = Keypair.random().publicKey();
  const faucet = Keypair.random().publicKey();
  const asset = new Asset('USDC', faucet);
  const build = (operations: xdr.Operation[], source = faucet) => {
    const builder = new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).setTimeout(30);
    for (const operation of operations) builder.addOperation(operation);
    return builder.build();
  };
  const trust = Operation.changeTrust({ asset, source: account });
  const pay = Operation.payment({ destination: account, asset, amount: '1' });
  assert.doesNotThrow(() => checkFaucetTransaction(build([trust, pay]), account));
  const refused = (operations: xdr.Operation[], source?: string) => assert.throws(() => checkFaucetTransaction(build(operations, source), account), UserError);
  refused([Operation.payment({ destination: faucet, asset, amount: '1', source: account })]);
  refused([Operation.payment({ destination: Keypair.random().publicKey(), asset, amount: '1' })]);
  refused([Operation.setOptions({ masterWeight: 0, source: account })]);
  refused([pay], account);
  refused([Operation.changeTrust({ asset, source: Keypair.random().publicKey() })]);
});

test('S3: an operator without enough funds gets a clear message and nothing is sent', async () => {
  const sent: string[] = [];
  const chain = {
    xlmBalance: async () => 12.5,
    friendbot: async (to: string) => {
      sent.push(to);
    },
  } as unknown as Chain;
  const operator = Keypair.random();
  await assert.rejects(ensureFunded(chain, operator, 'operator', 200), (error: Error) => {
    assert.ok(error instanceof UserError);
    assert.match(error.message, /operator account G\w+ holds 12\.5 XLM and this step needs at least 200/);
    assert.match(error.message, /Nothing was changed/);
    return true;
  });
  assert.deepEqual(sent, []);
});

test('a funded operator passes the balance check', async () => {
  const chain = { xlmBalance: async () => 9000 } as unknown as Chain;
  assert.equal(await ensureFunded(chain, Keypair.random(), 'operator', 200), 9000);
});
