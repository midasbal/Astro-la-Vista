// Measures one network fact the exit bot's source pool depends on: can ONE paying account have several Soroban transactions pending
// at once (sequence numbers n, n+1, n+2 sent back to back), and do they land in the same ledger?
// It uses two throwaway accounts made for this run and funded by friendbot, and sends 1-stroop transfers of the native token between
// them (the wallet side of nothing; no contract of ours, no pool, no market). Nothing is left running; nothing secret is printed.
//
// Usage: node scripts/phase4-source-probe.ts
import { Account, Asset, Keypair, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { addr, i128 } from '@astro/chain';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { run, say, step } from './lib/log.ts';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const server = chain.server;
  const sac = Asset.native().contractId(network.passphrase);
  const x = Keypair.random();
  const y = Keypair.random();
  step('Two throwaway accounts, funded by friendbot');
  await chain.friendbot(x.publicKey());
  await chain.friendbot(y.publicKey());
  say(`  paying account ${x.publicKey()}, other account ${y.publicKey()}`);

  const build = async (sequence: bigint, stroops: bigint): Promise<ReturnType<typeof TransactionBuilder.prototype.build>> => {
    const tx = new TransactionBuilder(new Account(x.publicKey(), (sequence - 1n).toString()), { fee: '1000000', networkPassphrase: network.passphrase })
      .addOperation(Operation.invokeContractFunction({ contract: sac, function: 'transfer', args: [addr(x.publicKey()), addr(y.publicKey()), i128(stroops)] }))
      .setTimeout(90)
      .build();
    const prepared = await server.prepareTransaction(tx);
    prepared.sign(x);
    return prepared;
  };

  for (const count of [2, 3]) {
    step(`${count} transactions from one paying account, sent back to back with sequence numbers n+1 to n+${count}`);
    const account = await server.getAccount(x.publicKey());
    const first = BigInt(account.sequenceNumber()) + 1n;
    const txs = [] as Awaited<ReturnType<typeof build>>[];
    for (let i = 0; i < count; i++) txs.push(await build(first + BigInt(i), BigInt(i + 1)));
    const sentAt = await chain.latestLedger();
    const statuses = [] as string[];
    for (const tx of txs) {
      const sent = await server.sendTransaction(tx);
      statuses.push(sent.status === 'ERROR' ? `ERROR (result ${sent.errorResult?.toXDR('base64') ?? 'none'})` : sent.status);
    }
    say(`  sendTransaction answers (in order): ${statuses.join(', ')} (ledger ${sentAt} when sending began)`);
    const ledgers: Array<number | string> = [];
    for (const [i, tx] of txs.entries()) {
      if (statuses[i] !== 'PENDING') {
        ledgers.push(`not accepted (${statuses[i]})`);
        continue;
      }
      const deadline = Date.now() + 60_000;
      let found: rpc.Api.GetTransactionResponse | undefined;
      while (Date.now() < deadline) {
        found = await server.getTransaction(Buffer.from(tx.hash()).toString('hex'));
        if (found.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) break;
        await pause(1000);
      }
      ledgers.push(found?.status === rpc.Api.GetTransactionStatus.SUCCESS ? found.ledger : `${found?.status ?? 'unknown'}`);
    }
    say(`  landed in ledgers: ${ledgers.join(', ')}`);
    say(`  tx hashes: ${txs.map((tx) => Buffer.from(tx.hash()).toString('hex')).join(' ')}`);
  }
}

if (import.meta.main) run(main);
