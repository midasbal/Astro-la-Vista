import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RULE_FILE, RULE_FROM, RULE_LINES, RULE_PROOFS, RULE_PROOFS_FILE, RULE_TO } from '../../apps/web/src/landing/rule-source.ts';
import { RULE_WORDS, buildRule } from '../../apps/web/src/landing/rule.ts';
import { colourLine, textOf } from '../../apps/web/src/landing/rust-colour.ts';
import { REPOSITORY_URL } from '../../apps/web/src/site/chrome.ts';
import { ruleProblems } from '../check-site.ts';
import { SHOWN, excerpt, proofCount, render } from '../make-rule-source.ts';
import { repoRoot } from '../lib/paths.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = readFileSync(`${repoRoot}/${RULE_FILE}`, 'utf8');
const css = read('../../apps/web/src/app/landing.css');

test('the lines the page shows are the contract\'s own lines, exactly (after removing their common indent), and the numbers say which', () => {
  assert.equal(RULE_FILE, 'contracts/exit-policy/src/decision.rs');
  assert.deepEqual([...RULE_LINES], excerpt(source, RULE_FROM, RULE_TO), 'the committed copy differs from the source: run node scripts/make-rule-source.ts');
  assert.equal(RULE_LINES.length, RULE_TO - RULE_FROM + 1);
  assert.ok(RULE_LINES.length <= 20, 'a compact panel');
  assert.equal(RULE_FROM, SHOWN.from);
  assert.equal(RULE_TO, SHOWN.to);
  // the shown lines begin and end on whole statements of `decide`, so that the excerpt reads as code and not as a cut
  assert.match(RULE_LINES[0] ?? '', /^if !call\.on_armed_pool/);
  assert.equal(RULE_LINES[RULE_LINES.length - 1], '}');
  assert.ok(source.split('\n')[RULE_FROM - 1]?.includes('on_armed_pool'));
  assert.ok(RULE_LINES.every((l) => !/[\u2013\u2014]/.test(l)));
  // and the whole generated file is what the generator would write now
  assert.equal(readFileSync(new URL('../../apps/web/src/landing/rule-source.ts', import.meta.url), 'utf8'), render(repoRoot));
});

test('the proof count is the number of harnesses in proofs.rs', () => {
  const proofs = readFileSync(`${repoRoot}/${RULE_PROOFS_FILE}`, 'utf8');
  assert.equal(RULE_PROOFS_FILE, 'contracts/exit-policy/src/proofs.rs');
  assert.equal(RULE_PROOFS, proofCount(proofs));
  assert.equal(RULE_PROOFS, (proofs.match(/kani::proof/g) ?? []).length, 'no harness of another form that the counter would miss');
  assert.ok(RULE_PROOFS > 0);
});

test("the panel claims no more of Kani than proofs.rs does: every input within each proof's bounds, not a sample", () => {
  const proofs = readFileSync(`${repoRoot}/${RULE_PROOFS_FILE}`, 'utf8');
  assert.match(proofs, /a model checker that tries every input rather than a sample/);
  assert.match(proofs, /Lists of up to three requests are covered/);
  assert.match(proofs, /kani::assume\(length <= 3\)/);
  assert.match(proofs, /#\[kani::unwind\(5\)\]/, 'the proofs set their own bounds');
  assert.equal(RULE_WORDS.proofsTail, "proof harnesses in proofs.rs. Kani, a model checker, tries every input within each proof's bounds, not a sample. The proofs cover the decision and the alarm arithmetic.");
  assert.ok(!/every input instead of a sample|all inputs|proves? (it|the rule) (is|cannot)/i.test(RULE_WORDS.proofsTail));
  // the bounds are the proofs' own, so the words name none of them (no number, no list length)
  assert.ok(!/\d|three|up to/.test(RULE_WORDS.proofsTail.replace(/proofs\.rs/, '')));
});

test('the colour only wraps the text: joined again, every shown line is the line, and each kind of piece has a class of our palette', () => {
  for (const line of RULE_LINES) assert.equal(textOf(colourLine(line)), line);
  const kinds = new Set(RULE_LINES.flatMap((l) => colourLine(l).map((p) => p.kind)));
  assert.ok(kinds.has('keyword') && kinds.has('type') && kinds.has('plain'));
  assert.deepEqual(colourLine('let a = "x"; // note').map((p) => p.kind), ['keyword', 'plain', 'string', 'plain', 'comment']);
  assert.deepEqual(colourLine('count += 1').map((p) => p.kind), ['plain', 'number']);
  assert.equal(textOf(colourLine('')), '');
  for (const kind of ['keyword', 'type', 'string', 'number', 'comment']) assert.match(css, new RegExp(`\\.rc-${kind}\\b`));
  assert.ok(!/style=|dangerouslySetInnerHTML/.test(read('../../apps/web/src/components/RulePanel.tsx')), 'no style attribute and no raw html');
  assert.ok(!/from '(highlight|prism|shiki|lowlight)/.test(read('../../apps/web/src/landing/rust-colour.ts')), 'no library');
});

test('the panel: the caption and the link name the same file and lines, the box scrolls inside itself, the numbers cannot be copied, no outside review is claimed otherwise', () => {
  const rule = buildRule();
  assert.equal(rule.caption, `${RULE_FILE}, lines ${RULE_FROM} to ${RULE_TO}`);
  assert.equal(rule.href, `${REPOSITORY_URL}/blob/main/${RULE_FILE}#L${RULE_FROM}-L${RULE_TO}`);
  assert.match(rule.label, /Rust/);
  assert.equal(rule.lines.length, RULE_LINES.length);
  assert.equal(rule.proofs, RULE_PROOFS);
  assert.match(RULE_WORDS.review, /^No outside reviewer has gone over the code yet\.$/);
  assert.ok(!/\d/.test(JSON.stringify(RULE_WORDS)), 'the words hold no figure');
  assert.ok(!/will (protect|save)|guarantee/i.test(JSON.stringify(RULE_WORDS)));
  const panel = read('../../apps/web/src/components/RulePanel.tsx');
  assert.match(panel, /<pre tabIndex=\{0\} aria-label=\{rule\.label\}>/, 'focusable so that a keyboard can scroll it, and named');
  assert.match(panel, /rel="noopener noreferrer"/);
  assert.match(css, /\.rule-code pre \{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.rl::before \{[^}]*content:\s*attr\(data-n\)[^}]*user-select:\s*none/, 'the line numbers are not part of what is selected');
  assert.match(css, /\.rule-code code \{[^}]*white-space:\s*pre/);
  assert.match(css, /\.rule-code code \{[^}]*overflow-wrap:\s*normal/, 'a line is never broken, it scrolls');
  assert.ok(!/(#[0-9a-f]{3,6}\b|rgb\()/i.test(css.slice(css.indexOf('"The whole rule"'))), 'tokens only in the panel\'s styles');
  // placed in the trust section, between the card and what the owner still relies on
  const trust = read('../../apps/web/src/components/Trust.tsx');
  assert.ok(trust.indexOf('<RulePanel />') > trust.indexOf('trust-figure') && trust.indexOf('<RulePanel />') < trust.indexOf('trust-still'));
});

test('check-site tells a good panel from a damaged one', () => {
  const rule = buildRule();
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rows = rule.lines.map((l) => `<span class="rl" data-n="${l.n}">${l.pieces.map((p) => (p.kind === 'plain' ? esc(p.text) : `<span class="rc-${p.kind}">${esc(p.text)}</span>`)).join('')}\n</span>`).join('');
  const good = `<div class="rule" id="rule"><figure><figcaption>${rule.caption}</figcaption><pre><code>${rows}</code></pre></figure><b class="rule-count">${rule.proofs}</b><p>${RULE_WORDS.review}</p><a href="${rule.href}" rel="noopener noreferrer" target="_blank">x</a></div><div class="trust-still"`;
  assert.deepEqual(ruleProblems(good), []);
  assert.match(ruleProblems(good.replace(`data-n="${RULE_FROM}"`, 'data-n="1"')).join(), /numbered 1/);
  assert.match(ruleProblems(good.replace('on_armed_pool', 'on_other_pool')).join(), /differs from the source/);
  assert.match(ruleProblems(good.replace(`<b class="rule-count">${rule.proofs}</b>`, '')).join(), /proof count/);
  assert.match(ruleProblems(good.replace(' rel="noopener noreferrer"', '')).join(), /link to the same lines/);
  assert.match(ruleProblems(good.replace('<div class="rule"', '<div class="rule" style="x"')).join(), /style attribute/);
  assert.match(ruleProblems(good.replace(rule.caption, 'decision.rs')).join(), /caption/);
  assert.match(ruleProblems('<div class="trust-still"').join(), /no "The whole rule"/);
});
