// Blend's testnet faucet, used the way Blend's own web app uses it: one request per account, from a
// server, never from a browser. It answers with a transaction that adds trustlines and pays test tokens
// to the account; the account signs and submits it.
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { UserError } from './log.ts';

export class FaucetUnavailable extends UserError {}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

interface FaucetOperation {
  type: string;
  source?: string;
  destination?: string;
}

/**
 * The faucet's transaction is built and signed by the faucet. The account only adds its signature for
 * its own trustlines, so before signing, every operation the account would authorize must be a
 * trustline, and every payment must come from someone else into the account.
 */
export function checkFaucetTransaction(transaction: { source: string; operations: FaucetOperation[] }, account: string): void {
  for (const operation of transaction.operations) {
    const from = operation.source ?? transaction.source;
    const harmless =
      (operation.type === 'changeTrust' && from === account) || (operation.type === 'payment' && from !== account && operation.destination === account);
    if (!harmless) throw new UserError(`The faucet's transaction contains an operation this script will not sign (${operation.type} from ${from === account ? 'this account' : 'another account'}).`);
  }
}

export async function requestFaucetAllocation(chain: Chain, account: Keypair, fetchImpl: Fetch = fetch): Promise<string> {
  const url = `${chain.network.faucetUrl}/getAssets?userId=${encodeURIComponent(account.publicKey())}`;
  let body: string;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = (await response.text()).trim();
  } catch (error) {
    throw new FaucetUnavailable(
      `Blend's testnet faucet could not be reached (${error instanceof Error ? error.message : String(error)}).\n` +
        'Everything else is set up and usable. To finish: run this script again when the faucet answers, or give the operator account some Blend backstop LP tokens.',
    );
  }
  const transaction = TransactionBuilder.fromXDR(body, chain.network.passphrase);
  if ('innerTransaction' in transaction) throw new UserError('The faucet answered with a fee bump transaction. Not signing it.');
  checkFaucetTransaction(transaction, account.publicKey());
  transaction.sign(account);
  const sent = await chain.server.sendTransaction(transaction);
  const done = await chain.server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== 'SUCCESS') throw new UserError(`The faucet transaction ${sent.hash} did not succeed (${done.status}).`);
  return sent.hash;
}
