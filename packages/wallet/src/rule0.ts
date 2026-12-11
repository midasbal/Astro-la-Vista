// Rule 0 of a wallet is what the wallet is made of: who may sign for it. Anyone who knew a credential id before the wallet was
// deployed could have deployed their own signer at the same address (the address depends on the deployer and the credential id only),
// so before a wallet is offered any funds the library reads rule 0 and refuses anything but exactly our signer.
import { SimulationError, u32 } from '@astro/chain';
import type { Chain } from '@astro/chain';
import { KNOWN } from '@astro/chain';

export type RuleZeroVerdict = { ok: true; publicKey: Uint8Array; credentialId: Uint8Array } | { ok: false; reason: string };

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((value, i) => value === b[i]);
const asBytes = (value: unknown): Uint8Array | undefined => (value instanceof Uint8Array ? Uint8Array.from(value) : undefined);

/**
 * Judges a decoded rule 0 (as `get_context_rule(0)` returns it). It must be the default rule with exactly one signer, an external
 * signer verified by the passkey verifier we ship, a key of the raw public key (65 bytes starting with 4) followed by the credential
 * id, and no policies and no expiry. When `expected` names a public key or credential id, the signer must carry exactly those.
 */
export function checkRuleZero(rule: unknown, expected: { publicKey?: Uint8Array; credentialId?: Uint8Array } = {}): RuleZeroVerdict {
  const no = (reason: string): RuleZeroVerdict => ({ ok: false, reason });
  if (typeof rule !== 'object' || rule === null) return no('The wallet has no first rule.');
  const record = rule as { id?: unknown; context_type?: unknown; signers?: unknown; policies?: unknown; policy_ids?: unknown; valid_until?: unknown };
  if (Number(record.id) !== 0) return no('The first rule is not rule 0.');
  const context = Array.isArray(record.context_type) ? record.context_type[0] : undefined;
  if (context !== 'Default') return no('Rule 0 is not the default rule.');
  if (record.valid_until !== null && record.valid_until !== undefined) return no('Rule 0 expires.');
  if (!Array.isArray(record.signers) || record.signers.length !== 1) return no('Rule 0 does not have exactly one signer.');
  // both lists must be present and empty: a rule that does not say is not accepted
  if (!Array.isArray(record.policies) || !Array.isArray(record.policy_ids)) return no('Rule 0 does not list its policies.');
  if (record.policies.length > 0 || record.policy_ids.length > 0) return no('Rule 0 has a policy attached.');
  const signer = record.signers[0] as unknown[];
  if (!Array.isArray(signer) || signer[0] !== 'External') return no('The signer of rule 0 is not a passkey signer.');
  if (signer[1] !== KNOWN.passkeyVerifier) return no('The signer of rule 0 uses a verifier that is not ours.');
  const key = asBytes(signer[2]);
  if (key === undefined || key.length < 66 || key[0] !== 4) return no('The signer of rule 0 has a key of the wrong shape.');
  const publicKey = key.slice(0, 65);
  const credentialId = key.slice(65);
  if (expected.publicKey !== undefined && !sameBytes(publicKey, expected.publicKey)) return no('The wallet at this address belongs to a different passkey.');
  if (expected.credentialId !== undefined && !sameBytes(credentialId, expected.credentialId)) return no('The wallet at this address belongs to a different credential.');
  return { ok: true, publicKey, credentialId };
}

/** Reads rule 0 of the wallet at `address` and judges it. A missing wallet is a refusal, not an exception. */
export async function readRuleZero(chain: Chain, viewer: string, address: string, expected: { publicKey?: Uint8Array; credentialId?: Uint8Array } = {}): Promise<RuleZeroVerdict> {
  // the address depends on the deployer and the salt only, not on the code: a contract of someone else's could answer rule 0 with our key.
  // So the code at the address must be the shared account wasm before anything it says counts. (A token contract has no such code.)
  const code = await chain.wasmHashOf(address).catch(() => undefined);
  if (code === undefined) return { ok: false, reason: 'There is no wallet at this address.' };
  if (code !== KNOWN.accountWasmHash) return { ok: false, reason: 'The contract at this address is not our wallet code.' };
  let rule: unknown;
  try {
    rule = await chain.view(viewer, address, 'get_context_rule', [u32(0)]);
  } catch (error) {
    if (error instanceof SimulationError) return { ok: false, reason: 'There is no wallet at this address.' };
    throw error;
  }
  return checkRuleZero(rule, expected);
}
