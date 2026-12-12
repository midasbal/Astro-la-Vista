// What it takes to put the public deployer account back as friendbot made it: master key weight 1, thresholds 0/0/0, no other signer,
// no flags. Pure: it reads the facts `readDeployerFacts` gives and says what would change; it sends nothing. The account's key is public
// by design (packages/chain/src/deployer.ts), so anyone can change the account; the same key can change it back, as long as it can still sign.
import { Operation, StrKey } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import type { DeployerFacts, SignerFact } from '@astro/chain';

export interface RestorePlan {
  /** What would change, one plain line each. Empty when the account is already as made. */
  changes: string[];
  /** The operations that do it, in order (each is signed by the deployer's own key). */
  operations: xdr.Operation[];
}

export type RestoreVerdict = { ok: true; plan: RestorePlan } | { ok: false; reason: string };

/** The `signer` argument of a set-options operation that removes this signer (weight 0), and a name for it. A signed-payload signer cannot be removed from here. */
function removal(key: SignerFact): { signer: Parameters<typeof Operation.setOptions>[0]['signer'] | undefined; name: string } {
  switch (key.kind) {
    case 'ed25519': {
      const name = StrKey.encodeEd25519PublicKey(key.bytes);
      return { signer: { ed25519PublicKey: name, weight: 0 }, name };
    }
    case 'preAuthTx':
      return { signer: { preAuthTx: key.bytes, weight: 0 }, name: `a pre-authorized transaction ${Buffer.from(key.bytes).toString('hex').slice(0, 12)}...` };
    case 'hashX':
      return { signer: { sha256Hash: key.bytes, weight: 0 }, name: `a hash signer ${Buffer.from(key.bytes).toString('hex').slice(0, 12)}...` };
    default:
      return { signer: undefined, name: 'a signed-payload signer' };
  }
}

/**
 * Runbook case 3: the account still exists and its own key can still sign. Case 4 (the key can no longer sign, or a flag that cannot be
 * cleared) is refused here in words: it needs a new deployer, not a repair.
 */
export function planRestore(facts: DeployerFacts): RestoreVerdict {
  const a = facts.account;
  if (a === undefined) return { ok: false, reason: 'The account does not exist. Run scripts/fund-deployer.ts (friendbot makes it again at the same address); there is nothing to restore.' };
  if (a.thresholds.length !== 4) return { ok: false, reason: 'The thresholds of the account could not be read, so nothing is planned.' };
  const [master, low, medium, high] = a.thresholds as [number, number, number, number];
  // a set-options that changes thresholds or signers needs the high threshold; the master key is the only key we hold
  if (master < high || master === 0) {
    return { ok: false, reason: `The deployer's own key can no longer sign changes to the account (master key weight ${master}, high threshold ${high}). It cannot be repaired. Add a new deployer instead (notes runbook, case 4).` };
  }
  if ((a.flags & 4) !== 0) return { ok: false, reason: 'The account is marked immutable, so its flags cannot be cleared. It is still usable for creating wallets only if the other settings are right; otherwise add a new deployer (notes runbook, case 4).' };
  const changes: string[] = [];
  const operations: xdr.Operation[] = [];
  const scalar: Parameters<typeof Operation.setOptions>[0] = {};
  if (master !== 1) {
    scalar.masterWeight = 1;
    changes.push(`master key weight ${master} to 1`);
  }
  if (low !== 0 || medium !== 0 || high !== 0) {
    scalar.lowThreshold = 0;
    scalar.medThreshold = 0;
    scalar.highThreshold = 0;
    changes.push(`thresholds ${low}/${medium}/${high} to 0/0/0`);
  }
  if (a.flags !== 0) {
    scalar.clearFlags = a.flags as never;
    changes.push(`clear account flags ${a.flags}`);
  }
  // the signers are removed first, while the thresholds still say what they said; the scalar settings come last
  if (a.signers > 0 && a.signerKeys === undefined) return { ok: false, reason: 'The account has extra signers but they could not be read, so nothing is planned.' };
  for (const key of a.signerKeys ?? []) {
    const gone = removal(key);
    if (gone.signer === undefined) return { ok: false, reason: `The account has ${gone.name}, which this script does not remove. Add a new deployer instead (notes runbook, case 4).` };
    operations.push(Operation.setOptions({ signer: gone.signer as never }));
    changes.push(`remove the signer ${gone.name}`);
  }
  if (Object.keys(scalar).length > 0) operations.push(Operation.setOptions(scalar));
  return { ok: true, plan: { changes, operations } };
}
