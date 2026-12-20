// Puts the public deployer account back as friendbot made it (runbook case 3 in the notes): master key weight 1, thresholds 0/0/0, no
// other signer, no flags. The deployer's key is public by design, so it signs for itself; each change is one transaction it pays for.
// Without --send this is a dry run: it reads the account, prints what it would change, and sends nothing.
//
// This is a write to the public deployer account: run it for real only after the owner approves it at the time.
// Usage: node scripts/restore-deployer.ts [--send]      (--dry-run is the default and may be given)
import { DEPLOYER_ADDRESS, deployerKeypair, judgeDeployer, readDeployerFacts } from '@astro/chain';
import type { DeployerFacts } from '@astro/chain';
import type { xdr } from '@stellar/stellar-sdk';
import { Chain } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { planRestore } from './lib/deployer-restore.ts';
import { run, say } from './lib/log.ts';

export interface RestoreDeps {
  read: () => Promise<DeployerFacts>;
  send: (operation: xdr.Operation) => Promise<string>;
  say: (line: string) => void;
}

/** The whole of the script, with the chain behind two functions so a test can watch what is sent. Returns the number of transactions sent. */
export async function restoreDeployer(deps: RestoreDeps, send: boolean): Promise<number> {
  const facts = await deps.read();
  const verdict = planRestore(facts);
  if (!verdict.ok) {
    deps.say(verdict.reason);
    return 0;
  }
  if (verdict.plan.changes.length === 0) {
    deps.say('The deployer account is already as it was made. Nothing to change.');
    return 0;
  }
  deps.say(`${send ? 'Changing' : 'Would change'}:`);
  for (const change of verdict.plan.changes) deps.say(`  ${change}`);
  if (!send) {
    deps.say('Dry run: nothing was sent. Add --send to do it (a write to the public deployer, with the owner approving it).');
    return 0;
  }
  let sent = 0;
  for (const operation of verdict.plan.operations) {
    deps.say(`  sent: ${await deps.send(operation)}`);
    sent += 1;
  }
  const after = judgeDeployer(await deps.read());
  deps.say(`Afterwards: ${after.ok ? 'OK' : 'FAIL'} ${after.reason}`);
  return sent;
}

async function main(): Promise<void> {
  const network = loadNetwork();
  const chain = new Chain(network);
  const send = process.argv.includes('--send') && !process.argv.includes('--dry-run');
  say(`public deployer ${DEPLOYER_ADDRESS}`);
  await restoreDeployer(
    {
      read: () => readDeployerFacts(chain),
      send: async (operation) => (await chain.send(deployerKeypair() as never, operation, { label: 'restore the deployer' })).hash,
      say,
    },
    send,
  );
}

if (import.meta.main) run(main);
