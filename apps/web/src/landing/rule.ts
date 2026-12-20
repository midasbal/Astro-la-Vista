// The words around "The whole rule" in the trust section: the exit policy's own source lines (landing/rule-source.ts, copied from the contract by
// scripts/make-rule-source.ts and compared with it by a test), a line on what they decide, the number of proof harnesses, and the existing line that no
// outside reviewer has gone over the code. The only figures are the line numbers and the proof count, both from rule-source.ts.
import { REPOSITORY_URL } from '../site/chrome.ts';
import { RULE_FILE, RULE_FROM, RULE_LINES, RULE_PROOFS, RULE_PROOFS_FILE, RULE_TO } from './rule-source.ts';
import { colourLine } from './rust-colour.ts';
import type { Piece } from './rust-colour.ts';

export const RULE_WORDS = {
  label: 'Source',
  heading: 'The whole rule',
  lead: 'These lines decide which single call an exit may be: the submit of the armed pool, with your own wallet as every party, for withdrawals of supply only, never collateral. The lines after them check that an alarm is on.',
  proofsTail: 'proof harnesses in proofs.rs. A model checker, Kani, tries every input within the bounds each proof sets, not a sample (the decision\'s proofs cover lists of up to three requests), for the decision and the alarm arithmetic.',
  review: 'No outside reviewer has gone over the code yet.',
  link: 'Read the file on GitHub',
} as const;

export interface RuleLine {
  readonly n: number;
  readonly pieces: readonly Piece[];
}
export interface Rule {
  readonly caption: string;
  readonly label: string;
  readonly lines: readonly RuleLine[];
  readonly proofs: number;
  readonly href: string;
}

/** The panel's data. The caption names the file and the lines honestly; the link goes to the same lines at the repository. */
export function buildRule(): Rule {
  return {
    caption: `${RULE_FILE}, lines ${RULE_FROM} to ${RULE_TO}`,
    label: `Source of the exit rule's decision, in Rust: ${RULE_FILE}, lines ${RULE_FROM} to ${RULE_TO}`,
    lines: RULE_LINES.map((text, i) => ({ n: RULE_FROM + i, pieces: colourLine(text) })),
    proofs: RULE_PROOFS,
    href: `${REPOSITORY_URL}/blob/main/${RULE_FILE}#L${RULE_FROM}-L${RULE_TO}`,
  };
}
export { RULE_PROOFS_FILE };
