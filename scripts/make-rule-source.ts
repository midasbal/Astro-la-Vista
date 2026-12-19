// Writes apps/web/src/landing/rule-source.ts: the lines of the exit policy's decision that the landing shows in "The whole rule", copied from
// contracts/exit-policy/src/decision.rs with their common indent removed, and the number of proof harnesses in proofs.rs. The contract source is read, never
// changed. A test (scripts/test/rule.test.ts) reads the same files and fails if the committed copy differs, so run this again whenever the contract file changes.
//
// Usage: node scripts/make-rule-source.ts        (no arguments)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './lib/paths.ts';

/** The shown lines of decision.rs, 1-based and inclusive: the gates on the call (which pool, which function, whose addresses, which requests). */
export const SHOWN = { file: 'contracts/exit-policy/src/decision.rs', from: 72, to: 91 } as const;
export const PROOFS_FILE = 'contracts/exit-policy/src/proofs.rs';

/** The lines from `from` to `to` (1-based, inclusive) with the indent they all share removed. */
export function excerpt(source: string, from: number, to: number): string[] {
  const lines = source.split('\n').slice(from - 1, to);
  const indent = Math.min(...lines.filter((l) => l.trim() !== '').map((l) => /^ */.exec(l)?.[0].length ?? 0));
  return lines.map((l) => l.slice(indent).trimEnd());
}

/** How many Kani proof harnesses a source holds. */
export const proofCount = (source: string): number => (source.match(/^\s*#\[kani::proof\]/gm) ?? []).length;

export function render(root: string): string {
  const lines = excerpt(readFileSync(join(root, SHOWN.file), 'utf8'), SHOWN.from, SHOWN.to);
  const proofs = proofCount(readFileSync(join(root, PROOFS_FILE), 'utf8'));
  return [
    '// Written by scripts/make-rule-source.ts from the contract source; do not edit by hand. scripts/test/rule.test.ts fails if it differs from the source.',
    `export const RULE_FILE = ${JSON.stringify(SHOWN.file)};`,
    `export const RULE_FROM = ${SHOWN.from};`,
    `export const RULE_TO = ${SHOWN.to};`,
    `export const RULE_PROOFS = ${proofs};`,
    `export const RULE_PROOFS_FILE = ${JSON.stringify(PROOFS_FILE)};`,
    `export const RULE_LINES: readonly string[] = ${JSON.stringify(lines, null, 2)};`,
    '',
  ].join('\n');
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (process.argv.length > 2) throw new Error('This script takes no arguments.');
  writeFileSync(join(repoRoot, 'apps/web/src/landing/rule-source.ts'), render(repoRoot));
  console.log('wrote apps/web/src/landing/rule-source.ts');
}
