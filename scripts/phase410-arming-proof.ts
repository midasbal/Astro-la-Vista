// Round 4.10 live proof, on the public testnet, with our own accounts only: a brand new smart wallet of ours (a software passkey) is made, funded, armed on
// the stack through the site's own path (`prepareArming`, with the site's fee ceiling and no cap of ours), disarmed and withdrawn, and the fee each
// transaction really paid is read back from the chain (resource fee, non-refundable part, rent).
//
// Usage: node scripts/phase410-arming-proof.ts      (no arguments; it refuses any)
// Environment: SECRETS_DIR (required), STACK (stack1 by default; stack2 arms practice USDC from a drip of 1,000 sent by the dispenser to the new wallet), LOG (a file to append the lines to).
// It sends: the wallet's deployment, a funding transfer (and for stack2 a drip), the observations the site makes before arming, the arming, the disarm and the withdraw.
// It prints addresses, hashes and fees only.
import { appendFileSync } from 'node:fs';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEPLOYER_ADDRESS, PRACTICE_LIMITS, UserError, addr, deployerKeypair, i128, positionOf, readContextFor, standardRestore } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { deployWallet, fundWallet, prepareArming, prepareDisarm, prepareWithdraw, readRule } from '@astro/wallet';
import type { PoolEnv, PoolRead } from '@astro/wallet';
import { newSoftPasskey, softSigner } from '@astro/wallet/soft';
import type { SoftPasskey } from '@astro/wallet/soft';
import { tokenBalance } from './lib/blend.ts';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { ensureKey, loadSecretJson, saveSecretJson } from './lib/keys.ts';
import { run, say, step } from './lib/log.ts';
import { readManifest } from './lib/manifest.ts';
import { buildAppConfig } from './make-app-config.ts';

const UNIT = 10_000_000n;
const out = (line: string): void => {
  say(line);
  if (process.env.LOG) appendFileSync(process.env.LOG, `${line}\n`);
};

export function parseArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new UserError(`This script takes no arguments (got ${argv.join(' ')}); STACK, SECRETS_DIR and LOG are environment variables.`);
}

/** What a transaction really paid, read back from the chain: the whole fee, the part for resources that is not refunded, and the rent. */
async function feeOf(chain: Chain, hash: string): Promise<string> {
  const tx = (await chain.server.getTransaction(hash)) as unknown as {
    resultXdr: { feeCharged: bigint | number };
    envelopeXdr: { v1: { tx: { ext: { sorobanData: { resourceFee: bigint | number } } } } };
    resultMetaXdr: { v4?: { sorobanMeta?: { ext?: { v1?: { totalNonRefundableResourceFeeCharged: bigint; rentFeeCharged: bigint } } } } };
  };
  const meta = tx.resultMetaXdr.v4?.sorobanMeta?.ext?.v1;
  return `charged ${Number(tx.resultXdr.feeCharged)}, asked for ${Number(tx.envelopeXdr.v1.tx.ext.sorobanData.resourceFee)}${meta ? `, of which rent ${Number(meta.rentFeeCharged)}, not refundable ${Number(meta.totalNonRefundableResourceFeeCharged)}` : ''}`;
}

async function main(): Promise<void> {
  parseArgs(process.argv.slice(2));
  const which = process.env.STACK ?? 'stack1';
  if (which !== 'stack1' && which !== 'stack2') throw new UserError('STACK must be stack1 or stack2.');
  const network = loadNetwork();
  const chain = new Chain(network);
  const manifest = readManifest(undefined, network.passphrase);
  if (!manifest?.practice) throw new UserError('The deployment record has no practice accounts.');
  const config = buildAppConfig(manifest, { commit: 'flow proof', builtAt: new Date().toISOString() });
  const stacks = config.stacks as StackConfig[];
  const stack = stacks.find((s) => s.id === which) as StackConfig;
  const symbol = which === 'stack1' ? 'XLM' : 'PUSDC';
  const supply = which === 'stack1' ? 20n * UNIT : 100n * UNIT;
  const payer = ensureKey(network.secretsDir, 'filler').keypair;
  const xlm = Asset.native().contractId(network.passphrase);

  step(`A brand new wallet of ours, armed on ${which} through the site's own path (no cap of ours)`);
  const name = `arming-proof-${which}-passkey`;
  const kept = loadSecretJson<SoftPasskey>(network.secretsDir, name);
  const passkey = kept ?? newSoftPasskey();
  if (kept === undefined) saveSecretJson(network.secretsDir, name, passkey);
  const made = await deployWallet({ chain, payer, xlm }, deployerKeypair(), softSigner(passkey));
  const wallet = made.wallet;
  out(`  wallet ${wallet.address}${made.created ? `, deploy tx ${made.hash} (${await feeOf(chain, made.hash as string)})` : ' (already there, from a stopped run)'}`);
  const env: PoolEnv = { chain, payer, stack, stacks, viewer: DEPLOYER_ADDRESS };
  const readEnv: PoolRead = { chain, stack, stacks, viewer: DEPLOYER_ADDRESS };
  const lumens = await tokenBalance(chain, DEPLOYER_ADDRESS, xlm, wallet.address);
  if (lumens < 25n * UNIT) {
    const funded = await fundWallet({ chain, payer, xlm }, wallet.address, 30n * UNIT - lumens);
    out(`  funded to 30 lumens, tx ${funded.hash} (charged ${funded.feeCharged}, asked for ${funded.resourceFee})`);
  }
  if (which === 'stack2') {
    const token = stack.assets['PUSDC'] as string;
    if ((await tokenBalance(chain, DEPLOYER_ADDRESS, token, wallet.address)) < supply) {
      const path = join(network.secretsDir, 'dispenser.secret');
      if (!existsSync(path) || (statSync(path).mode & 0o077) !== 0) throw new UserError(`${path} is missing or readable by others.`);
      const dispenser = Keypair.fromSecret(readFileSync(path, 'utf8').trim());
      const sent = await chain.invoke(dispenser, token, 'transfer', [addr(dispenser.publicKey()), addr(wallet.address), i128(PRACTICE_LIMITS.drip.pusdc)], { label: 'drip', maxFee: PRACTICE_LIMITS.maxFee, allowRestore: standardRestore([token, wallet.address]) });
      out(`  drip of practice USDC, tx ${sent.hash} (charged ${sent.feeCharged}, asked for ${sent.resourceFee})`);
    }
  }

  let armed = false;
  try {
    const prepared = await prepareArming(env, wallet, { symbol, amount: supply, level: 1 }, { progress: (line) => out(`  ${line}`) });
    for (const seen of prepared.observed) out(`  observation of ${seen.symbol}: tx ${seen.hash}, charged ${seen.fee}`);
    out(`  supply and arm: simulated ${prepared.prepared.fee} stroops against the site's ceiling of ${prepared.prepared.cap}`);
    const tx = await prepared.prepared.confirm();
    armed = true;
    out(`  armed in ledger ${tx.ledger}, tx ${tx.hash} (${await feeOf(chain, tx.hash)})`);
    const found = await readRule(readEnv, wallet.address);
    out(`  rule ${found?.rule}, level ${found?.level} (1 is Cautious)`);
  } finally {
    step('Clean up: disarm the wallet and withdraw its supply');
    if (armed) {
      try {
        const off = await prepareDisarm(env, wallet);
        out(`  disarm: simulated ${off.prepared.fee} against ${off.prepared.cap}`);
        const done = await off.prepared.confirm();
        out(`  disarm: tx ${done.hash} (${await feeOf(chain, done.hash)})`);
        const take = await prepareWithdraw(env, wallet, symbol);
        out(`  withdraw: simulated ${take.prepared.fee} against ${take.prepared.cap}`);
        const gone = await take.prepared.confirm();
        out(`  withdraw: tx ${gone.hash} (${await feeOf(chain, gone.hash)})`);
        const left = (await positionOf(readContextFor(chain, stack, DEPLOYER_ADDRESS), stack.pool as string, wallet.address, stack.assets[symbol] as string)).value;
        out(`  position left in the pool: ${Number(left) / 1e7}; rule ${(await readRule(readEnv, wallet.address)) === undefined ? 'gone' : 'still there'}`);
      } catch (error) {
        out(`  clean up failed: ${error instanceof Error ? error.message : String(error)} (the wallet's passkey is in the secrets directory as ${name})`);
      }
    }
  }
}

if (import.meta.main) run(main);
