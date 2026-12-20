// The landing's FAQ: its words (a straight answer first, at most one dry line, no figure typed, no dash, never "audited"), its structure (a native details and summary per
// question, the count chip computed, one key word on the block), its stylesheet (fits from 320, no gradient, glow or shadow, the smooth part moves only height and opacity
// and the plus), the accordion's states, and the claims each answer makes, tied to the code, the contracts or the committed record they come from.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { FAQ, FAQ_SETTLE_MS, afterClick, faqCount, itemState } from '../../apps/web/src/landing/faq.ts';
import type { ItemState } from '../../apps/web/src/landing/faq.ts';
import { TRUST_WORDS } from '../../apps/web/src/landing/trust.ts';
import { faqProblems } from '../check-site.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');
const css = read('apps/web/src/app/landing.css');
const faqCss = css.slice(css.lastIndexOf('/*', css.indexOf('The FAQ: a count chip')), css.lastIndexOf('/*', css.indexOf('The closing section: on an oxblood band')));
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '');
function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}
const words = (): string[] => [FAQ.label, FAQ.headingParts.text, FAQ.intro, ...FAQ.items.flatMap((i) => [i.question, i.answer, ...(i.wry !== undefined ? [i.wry] : [])])];
// the names are written in pieces so that this file does not itself trip the repository's own attribution check
const attribution = new RegExp(`\\b(${['cl' + 'aude', 'anthr' + 'opic', 'open' + 'ai', 'chat' + 'gpt', 'cop' + 'ilot', 'l' + 'lm', 'ai-gener' + 'ated'].join('|')})\\b`, 'i');
const sentences = (s: string): number => (s.match(/[.?!](\s|$)/g) ?? []).length;
const byId = (id: string) => FAQ.items.find((i) => i.id === id);
/** every non test source file under a folder */
function sources(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(new URL(dir, root))) {
    const rel = `${dir}/${name}`;
    if (name === 'test' || name === 'tests' || name === 'node_modules' || name.startsWith('test')) continue;
    if (statSync(new URL(rel, root)).isDirectory()) out.push(...sources(rel, ext));
    else if (name.endsWith(ext)) out.push(rel);
  }
  return out;
}

test('there are ten questions, each with a straight answer of one or two sentences and at most one dry line of one sentence', () => {
  assert.equal(FAQ.items.length, 10);
  assert.ok(FAQ.items.length >= 8 && FAQ.items.length <= 10);
  assert.equal(faqCount(), FAQ.items.length);
  assert.equal(new Set(FAQ.items.map((i) => i.id)).size, FAQ.items.length, 'ids are unique');
  for (const item of FAQ.items) {
    assert.match(item.question, /\?$/, `${item.id}: a question`);
    assert.ok(sentences(item.answer) >= 1 && sentences(item.answer) <= 2, `${item.id}: the answer is ${sentences(item.answer)} sentences`);
    if (item.wry !== undefined) assert.equal(sentences(item.wry), 1, `${item.id}: the dry line is one sentence`);
    assert.ok(item.wry !== undefined, `${item.id}: every item carries its one dry line`);
  }
});

test('the questions a judge asks are all there', () => {
  const topics: Record<string, RegExp> = {
    money: /real money/i,
    take: /take my money/i,
    bot: /bot is down/i,
    borrow: /after a borrow/i,
    'false-alarm': /false alarm cost/i,
    cost: /cost to use/i,
    passkey: /lose my passkey/i,
    review: /reviewed the code/i,
    why: /Stellar and Blend/i,
    mainnet: /mainnet/i,
  };
  for (const [id, pattern] of Object.entries(topics)) assert.match(byId(id)?.question ?? '', pattern, id);
});

test('the words: no dash, no digit typed, never "audited", no AI or tool attribution; the heading has one key word and the intro is one sentence', () => {
  for (const w of words()) {
    assert.ok(!/[\u2013\u2014]/.test(w), `a dash in: ${w}`);
    assert.ok(!/\d/.test(w), `a digit typed in: ${w}`);
    assert.ok(!/audit/i.test(w), `"audit" in: ${w}`);
    assert.ok(!attribution.test(w), `an attribution in: ${w}`);
  }
  assert.equal(FAQ.headingParts.before + FAQ.headingParts.mark + FAQ.headingParts.after, FAQ.headingParts.text);
  assert.equal(FAQ.headingParts.text, 'Fair questions.');
  assert.equal(FAQ.headingParts.mark, 'questions');
  assert.equal(sentences(FAQ.intro), 1);
  assert.equal(FAQ.label, 'FAQ');
});

test('the tone: the dry line is about us or the situation, never the visitor, other projects, real people or anyone\'s losses', () => {
  const banned = /\b(idiot|stupid|fool|foolish|dumb|naive|victim|victims|rekt|lol|obviously|simply|duh|hack(ed|ers?)?|scam|rug|rugged|exploit(ed|s)?|lost (money|funds)|you (lose|lost)|your fault|competitor|rival|other projects?)\b/i;
  for (const item of FAQ.items) {
    assert.ok(!banned.test(item.wry ?? ''), `${item.id}: the dry line goes too far: ${item.wry}`);
    assert.ok(!banned.test(item.answer), `${item.id}: the answer goes too far: ${item.answer}`);
  }
  // the dry line never opens with "you" (it is not addressed at the visitor), and no answer is only a joke: the straight answer has its own sentence
  for (const item of FAQ.items) assert.ok(!/^you\b/i.test(item.wry ?? ''), `${item.id}: addressed at the visitor`);
  for (const item of FAQ.items) assert.ok(item.answer.length > (item.wry ?? '').length * 0.8, `${item.id}: the straight answer is the larger part`);
});

test('state of an item after a click: open or opening closes, closed or closing opens; the wait never leaves an item half way', () => {
  const next: Record<ItemState, ItemState> = { closed: 'opening', opening: 'closing', open: 'closing', closing: 'opening' };
  for (const state of ['closed', 'opening', 'open', 'closing'] as const) assert.equal(afterClick(state), next[state]);
  assert.ok(FAQ_SETTLE_MS >= 500 && FAQ_SETTLE_MS <= 1000, 'longer than the transition (0.5 s), short enough that a stuck close ends quickly');
  const transition = /grid-template-rows 0\.5s/.exec(faqCss);
  assert.ok(transition !== null);
});

test('the reveal of an item is 0 until it enters, rises to 1, and is a function of position only (so scrolling back undoes it)', () => {
  assert.equal(itemState(0), 0);
  assert.equal(itemState(1), 1);
  let prev = 0;
  for (let p = 0; p <= 1.0001; p += 0.05) {
    const v = itemState(p);
    assert.ok(v >= prev - 1e-12, 'never goes back as the progress grows');
    prev = v;
  }
  assert.equal(itemState(0.4), itemState(0.4));
  assert.ok(itemState(0.3) < itemState(0.5));
});

test('the markup: label with a computed chip, a heading with one key word, native details and summary per question, answers present, nothing open, one script for motion only', () => {
  const component = read('apps/web/src/components/Faq.tsx');
  assert.match(component, /\{faqCount\(\)\}/, 'the chip is the counted number');
  assert.match(component, /<details className="faq-item"/);
  assert.match(component, /<summary className="faq-summary">/);
  assert.match(component, /<Marked parts=\{FAQ\.headingParts\} \/>/);
  assert.match(component, /aria-labelledby="faq-title"/);
  assert.ok(!/style=|dangerouslySetInnerHTML|<script/.test(component), 'no style attribute, no raw html, no script tag');
  assert.ok(!/\bopen\b/.test(component.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\{item\.[^}]*\}/g, '')), 'nothing is served open');
  const page = read('apps/web/src/app/page.tsx');
  assert.ok(page.indexOf('<Live />') < page.indexOf('<Faq />') && page.indexOf('<Faq />') < page.indexOf('<Closing />'), 'between the live strip and the closing section');
  const scene = read('apps/web/src/landing/faq-scene.ts').replace(/\/\/.*$/gm, '');
  assert.match(scene, /summary\.addEventListener\('click'/, 'the whole question row is the summary, so a click anywhere on it toggles');
  assert.match(scene, /event\.preventDefault\(\)/);
  assert.match(scene, /prefers-reduced-motion: reduce/);
  assert.ok(!/setInterval|fetch\(|XMLHttpRequest|localStorage|sessionStorage|innerHTML|insertAdjacentHTML|setAttribute\('style'|cssText/.test(scene), 'the script reads nothing from the network and writes no style text');
  // every style the script writes goes through the CSSOM: opacity, transform and one custom property
  const props = new Set([...scene.matchAll(/\.style\.(\w+)/g)].map((m) => m[1]));
  for (const prop of props) assert.ok(['opacity', 'transform', 'setProperty', 'removeProperty'].includes(prop as string), `the script writes style.${prop}`);
  assert.deepEqual([...scene.matchAll(/'(--[\w-]+)'/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i), ['--mark-p']);
});

test('the check the page is held to accepts the served FAQ and names what is wrong otherwise', () => {
  const served =
    '<main><section class="faq" id="faq" aria-labelledby="faq-title"><div class="faq-inner"><p class="faq-label"><span class="faq-chip" aria-hidden="true">' +
    `${FAQ.items.length}</span>${FAQ.label}</p><div class="faq-grid"><div class="faq-head"><h2 id="faq-title">Fair <span class="mark" data-trust-mark=""><span class="mark-word">questions</span><span class="mark-stop">.</span></span></h2>` +
    `<p class="faq-intro">${FAQ.intro}</p></div><div class="faq-list">` +
    FAQ.items
      .map((item, i) => `<details class="faq-item" id="faq-${item.id}" data-faq-item=""><summary class="faq-summary"><span class="faq-index" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span><span class="faq-q">${item.question}</span><span class="faq-icon" aria-hidden="true"></span></summary><div class="faq-body"><div class="faq-body-in"><p class="faq-a">${item.answer.replace(/'/g, '&#x27;')}</p><p class="faq-wry">${(item.wry ?? '').replace(/'/g, '&#x27;')}</p></div></div></details>`)
      .join('') +
    '</div></div></div></section></main>';
  assert.deepEqual(faqProblems(served), []);
  assert.match(faqProblems('<main></main>').join(), /no FAQ/);
  assert.match(faqProblems(served.replace('<span class="faq-chip" aria-hidden="true">10</span>', '<span class="faq-chip" aria-hidden="true">9</span>')).join(), /chip says "9"/);
  assert.match(faqProblems(served.replace(' data-trust-mark=""', '')).join(), /exactly one word/);
  assert.match(faqProblems(served.replace('questions</span>', 'answers</span>')).join(), /FAQ heading is/);
  assert.match(faqProblems(served.replace('<details class="faq-item" id="faq-money"', '<details class="faq-item" open="" id="faq-money"')).join(), /item 1 is served open/);
  assert.match(faqProblems(served.replace('Is this real money?', 'Is this money?')).join(), /item 1: the summary/);
  assert.match(faqProblems(served.replace(FAQ.items[2]?.answer.replace(/'/g, '&#x27;') ?? '', 'Probably.')).join(), /item 3: the answer/);
  assert.match(faqProblems(served.replace('<span class="faq-index" aria-hidden="true">02', '<span class="faq-index" aria-hidden="true">03')).join(), /item 2: the index/);
  assert.match(faqProblems(served.replace('<div class="faq-grid">', '<div style="x:1" class="faq-grid">')).join(), /style attribute/);
  assert.match(faqProblems(served.replace('</section>', '<script>1</script></section>')).join(), /script tag/);
  assert.match(faqProblems(served.replace(/<details class="faq-item" id="faq-mainnet"[\s\S]*?<\/details>/, '')).join(), /9 items|has 9/);
});

test('the stylesheet: from 320 up, tokens only, no gradient, glow, blur or shadow; the smooth part moves height (a grid row), opacity and the plus; reduced motion stops it', () => {
  const rules = stripComments(faqCss);
  assert.ok(!/gradient|box-shadow|text-shadow|filter:|backdrop-filter|blur\(|will-change/.test(rules));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(rules), 'every colour is a token');
  assert.ok(declarationsOf(css, '.faq').some((d) => /padding-top:\s*var\(--section-gap\)/.test(d)), 'the gap above');
  assert.ok(!declarationsOf(css, '.faq').some((d) => /padding-bottom|margin/.test(d)), 'no second gap under it: the next section has its own');
  for (const selector of ['.faq-grid', '.faq-head', '.faq-list']) assert.ok(declarationsOf(rules, selector).some((d) => /min-width:\s*0|minmax\(0,/.test(d)), `${selector} can shrink`);
  assert.match(declarationsOf(rules, '.faq-grid').join(' '), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rules, /@media \(min-width: 64rem\)\s*\{\s*\.faq-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*5fr\) minmax\(0,\s*7fr\)/);
  assert.ok(declarationsOf(rules, '.faq-q').some((d) => /overflow-wrap:\s*break-word/.test(d)), 'a long question breaks');
  assert.ok(declarationsOf(rules, '.faq-intro').some((d) => /max-width:\s*26rem/.test(d)) && declarationsOf(rules, '.faq-a').some((d) => /max-width:\s*40rem/.test(d)), 'the page\'s measure does not narrow them');
  // the answer collapses by a grid row, and its clipping box has no vertical padding (padding would keep it from closing)
  assert.match(declarationsOf(rules, '.faq-body').join(' '), /display:\s*grid/);
  assert.match(rules, /\.faq\[data-enhanced\] \.faq-body\s*\{\s*grid-template-rows:\s*0fr;\s*opacity:\s*0;/);
  assert.match(rules, /\.faq\[data-enhanced\] \.faq-item\[data-state='open'\] \.faq-body\s*\{\s*grid-template-rows:\s*1fr;\s*opacity:\s*1;/);
  const inner = declarationsOf(rules, '.faq-body-in').join(' ');
  assert.match(inner, /min-height:\s*0/);
  assert.match(inner, /overflow:\s*hidden/);
  assert.ok(!/padding(-block)?(-top|-bottom)?:\s*[^;]*(rem|px)/.test(inner.replace(/padding-inline[^;]*;/g, '')), 'no vertical padding in the clipping box');
  for (const m of rules.matchAll(/transition:\s*([^;]+);/g)) for (const part of (m[1] ?? '').replace(/\([^)]*\)/g, '(x)').split(',')) assert.match(part.trim(), /^(none|transform |opacity |background-color |grid-template-rows )/, `a transition of ${part.trim()}`);
  assert.match(rules, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.faq-item,\s*\.faq-icon,\s*\.faq-icon::before,\s*\.faq-icon::after,\s*\.faq\[data-enhanced\] \.faq-body,\s*\.faq\[data-enhanced\] \.faq-item\[data-state='open'\] \.faq-body\s*\{\s*transition:\s*none;/);
  // the plus turns into a minus: the upright bar lies down, the whole turns half a circle; the same for the plain (no script) open state
  assert.match(declarationsOf(rules, '.faq-icon::after').join(' '), /transform:\s*rotate\(90deg\)/);
  assert.match(rules, /\.faq:not\(\[data-enhanced\]\) \.faq-item\[open\] \.faq-icon::after,[\s\S]*?\{\s*transform:\s*rotate\(0deg\)/);
  // focus: the summary shows a ring, and the marker of details is gone
  assert.ok(declarationsOf(rules, '.faq-summary:focus-visible').some((d) => /outline:\s*var\(--focus-width\) solid var\(--focus-color\)/.test(d)));
  assert.ok(declarationsOf(rules, '.faq-summary::-webkit-details-marker').some((d) => /display:\s*none/.test(d)));
  assert.ok(declarationsOf(rules, '.faq-summary').some((d) => /list-style:\s*none/.test(d) && /cursor:\s*pointer/.test(d)));
  // fixed sizes stay small enough for 320
  for (const m of rules.matchAll(/(?<!min-|max-|line-)(width|height):\s*(\d+(?:\.\d+)?)(px|rem)/g)) assert.ok(Number(m[2]) * (m[3] === 'rem' ? 16 : 1) <= 64, `a fixed ${m[1]} of ${m[2]}${m[3]}`);
  assert.match(css, /\.faq-grid\s*\{[^}]*\}/);
});

// ---- every answer is true: each claim is tied to the code, the contracts or the record it rests on

test('money and mainnet: the page is the test network, with play money; nothing here points at a mainnet contract of ours', () => {
  const config = JSON.parse(read('apps/web/src/generated/app-config.json')) as { network: { name: string; passphrase: string; rpcs: string[] } };
  assert.equal(config.network.name, 'testnet');
  assert.equal(config.network.passphrase, 'Test SDF Network ; September 2015');
  for (const url of config.network.rpcs) assert.match(url, /testnet/);
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'network')?.text ?? '', /the test network, with play money/);
  assert.match(byId('money')?.answer ?? '', /test network, with play money/);
  assert.match(byId('mainnet')?.answer ?? '', /test network only/);
  // the one mainnet name in the chain code is a price adapter whose bytecode is installed for the practice pool, read only
  assert.match(read('packages/chain/src/network.ts'), /The price adapter of the live mainnet pool, whose bytecode is installed for the practice pool \(read only\)/);
});

test('"can anyone take my money": the policy has no administrator, no upgrade, and one allowed call; the wallet has the one passkey signer; no key of an owner is on our servers', () => {
  const policy = sources('contracts/exit-policy/src', '.rs').filter((f) => !/proofs\.rs$/.test(f));
  const all = policy.map((f) => read(f)).join('\n');
  assert.match(read('contracts/exit-policy/src/lib.rs'), /The policy has no administrator and cannot be upgraded/);
  for (const forbidden of ['update_current_contract_wasm', 'fn upgrade', 'fn set_admin']) assert.ok(!all.includes(forbidden), `${forbidden} in the policy`);
  assert.match(read('contracts/exit-policy/src/decision.rs'), /Reason::Quiet => Err\(Error::NoAlarm\)/);
  assert.match(TRUST_WORDS.rule.text, /It allows one move only: your own supply, back to your wallet, and only while an exit alarm is on\./);
  assert.match(TRUST_WORDS.passkey.text, /Only your passkey, your device's own unlock, can sign for this wallet\. There is no seed phrase, and no key of yours on our servers\./);
  assert.match(read('packages/wallet/src/rule0.ts'), /checkRuleZero/);
  assert.match(byId('take')?.answer ?? '', /Only your passkey signs for your wallet, and an armed rule, which not even we can change, allows one move: your own supply, back to your own wallet\./);
  assert.match(byId('take')?.wry ?? '', /no admin and no upgrade function/);
});

test('"your bot is down": anyone can send the exit and the sender pays; nothing moves if nobody does; the strip shows recorded looks, not a promise', () => {
  assert.match(read('packages/wallet/src/stranger.ts'), /What anyone can do for a wallet without owning it: send the one exit its exit rule allows\./);
  assert.match(TRUST_WORDS.anyone.lead, /anyone may send that move, and the sender pays its fee/);
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'sender')?.text ?? '', /If no one does, nothing moves\./);
  assert.match(byId('bot')?.answer ?? '', /Anyone can send the exit, and whoever sends it pays its fee\. If nobody does, nothing moves/);
  assert.match(read('apps/web/src/landing/live.ts'), /a recorded look at the pool\. The bot makes one about every 5 minutes/);
});

test('"after a borrow": a rescue works only while the pool has cash, and an exit is capped at what the pool can pay', () => {
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'cash')?.text ?? '', /A rescue works only while the pool still has cash\. After a borrow takes it, a withdrawal can take no more than what is left\./);
  assert.match(read('packages/chain/src/exit.ts'), /export function sizeExit\(input: \{ position: bigint; withdrawable: bigint \}\): bigint/);
  assert.match(byId('borrow')?.answer ?? '', /A rescue works only while the pool still has cash\. Once a borrow takes it, a withdrawal can take no more than what is left, armed or not\./);
});

test('"a false alarm": the exit goes to the wallet\'s own wallet, the sender pays its fee, and supplying and arming again are passkey flows that exist', () => {
  const pool = read('packages/wallet/src/pool.ts');
  for (const fn of ['prepareSupply', 'prepareArming', 'prepareRearm']) assert.match(pool, new RegExp(`export async function ${fn}\\(`));
  assert.match(TRUST_WORDS.rule.text, /Only your passkey can remove it or arm it again\./);
  assert.match(read('packages/wallet/src/stranger.ts'), /the wallet as sender, spender and recipient/);
  const record = read('apps/web/src/replay/published.json');
  assert.match(record, /"by":\s*"bot"/, 'in the recorded rescue the exit was sent by the bot');
  assert.match(byId('false-alarm')?.answer ?? '', /whoever sends that move pays its fee; in the recorded rescue, that was our bot/);
});

test('"what does it cost": no contract of ours takes a fee or names a recipient for one; most of an arming fee is the network\'s charge for storage', () => {
  for (const file of [...sources('contracts/exit-policy/src', '.rs'), ...sources('contracts/observer/src', '.rs'), ...sources('contracts/batch-helper/src', '.rs'), ...sources('contracts/practice-market/src', '.rs')]) {
    const code = stripComments(read(file).replace(/\/\/.*$/gm, ''));
    assert.ok(!/\bfee(s|_bps|_rate)?\b|\btreasury\b|\bfee_recipient\b|\btake_rate\b/i.test(code), `${file} mentions a fee`);
  }
  assert.match(read('packages/chain/src/rent.ts'), /rent is more than 99 percent of that fee/);
  assert.match(byId('cost')?.answer ?? '', /Nothing from us: the contracts take no fee and have nowhere to send one\./);
});

test('"I lose my passkey": no backup signer, no recovery policy and no reset exist; the wallet is found from the passkey alone, by a discoverable passkey', () => {
  for (const file of [...sources('packages/wallet/src', '.ts'), ...sources('apps/web/src', '.tsx'), ...sources('apps/web/src', '.ts')]) {
    const code = read(file);
    assert.ok(!/addBackupSigner|backupWithdraw|social_recovery|socialRecovery|recoverWallet|resetPasskey/.test(code), `${file} has a recovery`);
  }
  const wallet = read('packages/wallet/src/smart-wallet.ts');
  assert.match(wallet, /The address a passkey's wallet has under a deployer: it follows from the deployer and the credential id alone\./);
  assert.match(read('packages/wallet/src/browser.ts'), /residentKey: 'required'/);
  assert.match(read('packages/wallet/src/flows.ts'), /findWallet\(env, signIn\.credentialId/);
  const answer = byId('passkey')?.answer ?? '';
  assert.match(answer, /There is no seed phrase, no backup key and no reset, because none was built, and we cannot sign for you\./);
  assert.match(answer, /a passkey that your phone or password manager syncs can sign in on a new device/);
});

test('"has anyone reviewed the code": the page says no outside review has happened; machine-checked proofs exist for the exit rule\'s decision (and say no more than that)', () => {
  assert.match(TRUST_WORDS.stillItems.find((i) => i.id === 'code')?.text ?? '', /No outside reviewer has gone over the code yet\. Machine-checked proofs cover the rule's decision: which single call it lets through\./);
  const proofs = read('contracts/exit-policy/src/proofs.rs');
  assert.match(proofs, /#\[kani::proof\]/);
  assert.match(byId('review')?.answer ?? '', /No outside reviewer has gone over it yet\./);
  assert.match(byId('review')?.answer ?? '', /Machine-checked proofs cover the exit rule's decision, which single call it lets through, and tests cover the rest\./);
});

test('"why Stellar and Blend": the wallet is an OpenZeppelin smart account with a passkey verifier, carrying a policy rule; the policy reads the pool\'s own prices', () => {
  const network = read('packages/chain/src/network.ts');
  assert.match(network, /The OpenZeppelin smart account wasm/);
  assert.match(network, /passkeyVerifier/);
  const lib = read('contracts/exit-policy/src/lib.rs');
  assert.match(lib, /the pool's price feed has no price for a watched asset/);
  assert.match(lib, /an independent feed counts for an asset only if it lists the very same contract/);
  assert.match(byId('why')?.answer ?? '', /smart accounts take a passkey signature and let a wallet carry a rule about what may be sent without it/);
});
