import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isPublicReplay } from '@astro/chain/replay';
import type { PublicReplay } from '@astro/chain/replay';
import { VERIFY_WORDS, buildVerify, explorerTxUrl, shorten, stackOfRun } from '../../apps/web/src/landing/verify.ts';
import { verifyProblems } from '../check-site.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const record: unknown = JSON.parse(read('../../apps/web/src/replay/published.json'));
if (!isPublicReplay(record)) throw new Error('the committed replay record is not a public replay');
const replay: PublicReplay = record;
const config = JSON.parse(read('../../apps/web/src/generated/app-config.json')) as { stacks: { id: string; runs?: { run: number; pool: string; served?: boolean }[] }[] };
const verify = buildVerify(replay, config.stacks);
if (verify === undefined) throw new Error('the committed record gives no band');
const css = read('../../apps/web/src/app/landing.css');

test('the band\'s hash and address are the record\'s (the bot\'s exit of wallet W, and W\'s own address), the stack is the one that ran it, and nothing is typed', () => {
  const exit = replay.exits.find((e) => e.by === 'bot' && e.wallet === 'w');
  const wallet = replay.wallets.find((w) => w.wallet === 'W');
  assert.equal(verify.checks[0]?.code?.full, exit?.tx);
  assert.equal(verify.checks[0]?.link.href, `https://stellar.expert/explorer/testnet/tx/${exit?.tx}`);
  assert.equal(verify.checks[2]?.code?.full, wallet?.address);
  const stack = stackOfRun(replay, config.stacks);
  assert.equal(stack, 'stack2', 'the recorded pool belongs to Stack 2');
  // the status page looks for a wallet's exit rule on the stack's served runs (the default run first), not only on the default run, so the wallet's own run is the one it reads
  const runConfig = config.stacks.find((s) => s.id === stack)?.runs?.find((r) => r.run === replay.run);
  assert.equal(runConfig?.served, true, 'the recorded run is served, so /check finds W\'s rule on its own run');
  assert.ok((config.stacks.find((s) => s.id === stack)?.runs ?? []).some((r) => r.served === true && r.run !== replay.run), 'a default run that is another one: the page does not depend on it');
  assert.match(read('../../packages/wallet/src/pool.ts'), /the wallet's exit rule is looked for on every served run of the stack \(the default run first\): the page shows the run the wallet really is on/);
  assert.match(read('../../packages/wallet/src/pool.ts'), /findExitRuleAmongFast\(readCtx\(env\), wallet, servedPools\(env\.stack\), policy\)/);
  assert.equal(verify.checks[2]?.link.href, `/check/${wallet?.address}?stack=${stack}`);
  assert.equal(verify.checks[1]?.link.href, '/rescue#verify');
  assert.deepEqual(verify.checks.map((c) => c.id), ['explorer', 'verify', 'status']);
  assert.ok(!/[0-9a-f]{40}|C[A-Z2-7]{55}/.test(read('../../apps/web/src/landing/verify.ts')), 'no hash or address typed in the code');
  assert.ok(!/\d/.test(JSON.stringify(VERIFY_WORDS)), 'the words hold no figure');
});

test('what the record lacks, the band does not invent: no bot exit, no address, an unknown stack or a bad hash is no band at all', () => {
  const copy = (change: (r: PublicReplay) => void): PublicReplay => {
    const r = JSON.parse(JSON.stringify(replay)) as PublicReplay;
    change(r);
    return r;
  };
  assert.equal(buildVerify(copy((r) => r.exits.forEach((e) => (e.by = 'owner'))), config.stacks), undefined);
  assert.equal(buildVerify(copy((r) => r.wallets.forEach((w) => delete w.address)), config.stacks), undefined);
  assert.equal(buildVerify(replay, []), undefined);
  assert.equal(buildVerify(replay, config.stacks.map((s) => ({ ...s, runs: (s.runs ?? []).map((r) => ({ ...r, served: false })) }))), undefined, 'a run that is not served would read as not armed on /check: no link');
  // the line about the pool is said only when the record says it
  assert.match(verify.checks[2]?.line ?? '', /Nothing is left in the pool: the money is back in the wallet\. If its alarm shows on, that is the pool now, not the rescue\.$/);
  const w = (r: PublicReplay): void => r.wallets.forEach((x) => { if (x.wallet === 'W') x.stillInPool = '5'; });
  assert.ok(!/Nothing is left/.test(buildVerify(copy(w), config.stacks)?.checks[2]?.line ?? ''));
  assert.match(buildVerify(copy(w), config.stacks)?.checks[2]?.line ?? '', /If its alarm shows on, that is the pool now, not the rescue\.$/, 'the clause about the pool\'s alarm is there in either case');
  assert.ok(!/alarm (is|was) on|alarm 2/i.test(verify.checks[2]?.line ?? ''), 'it says what the page may show, never what the alarm is');
  assert.equal(buildVerify(copy((r) => r.exits.forEach((e) => (e.tx = 'abc'))), config.stacks), undefined);
});

test('shortening keeps both ends and the explorer address has the documented form', () => {
  assert.equal(shorten('abcdefghijklmnopqrstuvwxyz'), 'abcdefgh\u2026uvwxyz');
  assert.equal(shorten('short'), 'short');
  assert.equal(explorerTxUrl('a'.repeat(64)), `https://stellar.expert/explorer/testnet/tx/${'a'.repeat(64)}`);
  assert.equal(verify.checks[0]?.code?.short.length, 15);
});

test('the markup: outside link marked, the whole values in the accessible names, and check-site names each kind of damage', () => {
  const band = read('../../apps/web/src/components/Verify.tsx');
  assert.match(band, /rel: 'noopener noreferrer', target: '_blank'/);
  assert.match(band, /<span className="visually-hidden">\{check\.code\.label\}<\/span>/);
  assert.ok(!/style=|dangerouslySetInnerHTML/.test(band));
  const html = (v: typeof verify): string =>
    `<section class="verify" id="check"><ol>${v.checks
      .map(
        (c) =>
          `<li class="verify-check" data-check="${c.id}"><code class="verify-code"${c.code ? ` title="${c.code.full}"` : ''}>${c.code ? `<span>${c.code.short}</span><span>${c.code.label}</span>` : ''}</code><a class="verify-link" href="${c.link.href}"${c.link.external ? ' rel="noopener noreferrer" target="_blank"' : ''}>x</a></li>`,
      )
      .join('')}</ol></section>`;
  const good = html(verify);
  assert.deepEqual(verifyProblems(good, verify), []);
  assert.match(verifyProblems(good.replace(' rel="noopener noreferrer"', ''), verify).join(), /lacks rel/);
  assert.match(verifyProblems(good.replace('stellar.expert', 'example.org'), verify).join(), /expected https:\/\/stellar\.expert/);
  assert.match(verifyProblems(good.replace(`title="${verify.checks[0]?.code?.full}"`, ''), verify).join(), /whole value/);
  assert.match(verifyProblems(good.replace('href="/rescue#verify"', 'href="/rescue"'), verify).join(), /expected \/rescue#verify/);
  assert.match(verifyProblems(good.replace('<section class="verify"', '<section class="verify" style="x"'), verify).join(), /style attribute/);
  assert.match(verifyProblems('<main></main>', verify).join(), /no "Check it yourself" band/);
  assert.match(verifyProblems(good, undefined).join(), /no band to check/);
});

test('the layout: three cards stacked, in a row from 48rem, tokens only, no shadow or gradient, the link a real tap target', () => {
  const part = css.slice(css.indexOf('"Check it yourself"'), css.indexOf('"The whole rule"'));
  assert.match(part, /\.verify-checks \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /@media \(min-width: 48rem\) \{\s*\.verify-checks \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(part, /\.verify-link \{[^}]*min-height:\s*2\.75rem/);
  // under 48rem a check is a compact row (number and title on one line, the rest in the second column); from 48rem the card again
  assert.match(part, /\.verify-check \{[^}]*display:\s*grid[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/);
  assert.match(css, /@media \(min-width: 48rem\) \{[\s\S]*?\.verify-check \{\s*display: flex;\s*flex-direction: column;/);
  assert.match(part, /\.verify-checks \{[^}]*gap:\s*var\(--space-2\)/);
  assert.ok(verify.checks.every((c) => c.title.length <= 20), 'a title fits one line of a row on a phone');
  assert.match(part, /\.verify-code \{[^}]*max-width:\s*100%/);
  assert.ok(!/(#[0-9a-f]{3,6}\b|rgb\(|gradient|shadow|blur)/i.test(part), 'tokens only');
});
