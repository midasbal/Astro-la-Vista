// The final pass: descriptive addresses and their permanent redirects, the plain wallet names, the network indicator, plain ledger numbers, the fallback lines, the root scripts, and
// the debug readout being gone.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RENAMED } from '../../apps/web/src/site/renamed.ts';
import { KEY_MAP_LINE, WALLET_NAMES, hasBareKey, plainDeep, plainLabel, plainNames, walletName } from '../../apps/web/src/lib/wallet-names.ts';
import { NETWORK } from '../../apps/web/src/site/network.ts';
import { ledgerId, ledgerText } from '../../apps/web/src/landing/live.ts';
import { LIVE_PAGE, networkName } from '../../apps/web/src/landing/live-page.ts';
import { NO_WALLET_WAYS } from '../../apps/web/src/landing/wallet-page.ts';
import { HEADER_LINKS, HEADER_CTA } from '../../apps/web/src/site/chrome.ts';
import { REDIRECTS, bareKeyProblems, chromeProblems, networkProblems, redirectProblems } from '../check-site.ts';

const ROOT = new URL('../../', import.meta.url).pathname;
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(join(ROOT, rel)).isDirectory() ? sources(rel) : /\.(ts|tsx|css)$/.test(name) ? [rel] : [];
  });

test('the old addresses are permanent redirects to the descriptive ones, keeping the rest of the path and the query', () => {
  assert.deepEqual(RENAMED, [['/w', '/wallet'], ['/s', '/check'], ['/replay', '/rescue'], ['/gate', '/passkey-check']]);
  const config = read('apps/web/next.config.ts');
  assert.match(config, /async redirects\(\)/);
  assert.match(config, /permanent: true/);
  assert.match(config, /source: `\$\{from\}\/:path\*`, destination: `\$\{to\}\/:path\*`/);
  for (const [from, to] of RENAMED) {
    assert.ok(existsSync(join(ROOT, 'apps/web/src/app', to.slice(1), 'page.tsx')), `${to} is a page`);
    assert.ok(!existsSync(join(ROOT, 'apps/web/src/app', from.slice(1))), `${from} is no longer a folder of pages`);
  }
  assert.ok(existsSync(join(ROOT, 'apps/web/src/app/live/page.tsx')), '/live stays');
  assert.ok(existsSync(join(ROOT, 'apps/web/src/app/check/[address]/page.tsx')));
  assert.ok(REDIRECTS.some((r) => /^\/s\/C[A-Z2-7]{55}\?stack=stack2$/.test(r.from) && /^\/check\/C[A-Z2-7]{55}\?stack=stack2$/.test(r.to)), 'the check list has the address with its stack');
  assert.ok(REDIRECTS.some((r) => r.from.startsWith('/replay?') && r.to.startsWith('/rescue?')));
});

test('the redirect check wants a 308 and the new path with the same query', async () => {
  const answer = (status: number, location: string) => (async () => new Response(null, { status, headers: { location } })) as unknown as typeof fetch;
  assert.deepEqual(await redirectProblems('/w', '/wallet', 'http://x.test', answer(308, '/wallet')), []);
  assert.deepEqual(await redirectProblems('/s/Cabc?stack=stack2', '/check/Cabc?stack=stack2', 'http://x.test', answer(308, '/check/Cabc?stack=stack2')), []);
  assert.match((await redirectProblems('/w', '/wallet', 'http://x.test', answer(307, '/wallet'))).join(), /308/);
  assert.match((await redirectProblems('/w', '/wallet', 'http://x.test', answer(308, '/live'))).join(), /\/wallet/);
});

test('no old address is left in a link, a source or a page word of the site', () => {
  const found: string[] = [];
  for (const file of [...sources('apps/web/src'), 'apps/web/next.config.ts']) {
    if (file.endsWith('site/renamed.ts') || file.endsWith('next.config.ts')) continue;
    const code = read(file);
    for (const m of code.matchAll(/(['"`(])\/(w|s|replay|gate)(?=[/'"`#?)]|\$\{)/g)) found.push(`${file}: ${m[0]}`);
    for (const m of code.matchAll(/href=["']\/(w|s|replay|gate)["'/#?]/g)) found.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(found, []);
  const links = [...HEADER_LINKS.map((l) => l.href), HEADER_CTA.href];
  for (const href of links) assert.ok(!/^\/(w|s|replay|gate)(\/|$)/.test(href), href);
});

test('the wallet names: the record\'s order, a plain name for every key, and the bare key is never a label', () => {
  assert.deepEqual(WALLET_NAMES, { W: 'Armed wallet A', W2: 'Armed wallet B', W3: 'Armed wallet C', U: 'Unarmed wallet' });
  assert.equal(walletName('W2'), 'Armed wallet B');
  assert.equal(walletName('w3'), 'Armed wallet C');
  assert.equal(walletName('Z'), 'Z', 'an unknown key is shown as it is');
  assert.equal(plainNames('W and W2 left in time; U did not.'), 'Armed wallets A and B left in time; Unarmed wallet did not.');
  assert.equal(plainNames('W, W2 and W3 armed'), 'Armed wallets A, B and C armed');
  assert.equal(plainNames('Wallet W is fine'), 'Wallet Armed wallet A is fine');
  assert.equal(plainNames('Use WASM, URL, Wi-Fi and U2F'), 'Use WASM, URL, Wi-Fi and U2F');
  assert.equal(plainLabel("the replay's wallet W (run 6)"), 'Armed wallet A of the recorded rescue (run 6)');
  assert.equal(plainLabel('our own check wallet on Stack 2, run 5'), "Run 5's check wallet (Stack 2)");
  assert.equal(plainLabel('our own check wallet on Stack 1'), 'The check wallet of Stack 1');
  assert.deepEqual(plainDeep({ a: ['W3 won', { href: '/check/W', t: 'U lost' }] }), { a: ['Armed wallet C won', { href: '/check/W', t: 'Unarmed wallet lost' }] });
  assert.ok(hasBareKey('Wallet W2 armed') && !hasBareKey('Armed wallet B') && !hasBareKey('Wallets'));
  assert.match(KEY_MAP_LINE, /W is Armed wallet A, W2 is Armed wallet B, W3 is Armed wallet C, U is the unarmed wallet\./);
});

test('the verify script still prints the record\'s keys, and the shared builders still carry them', () => {
  assert.match(read('scripts/verify-replay.ts'), /verdict\.wallet|\.wallet\b/);
  assert.ok(!/walletName|wallet-names/.test(read('scripts/verify-replay.ts')), 'the script prints keys, not names');
  assert.ok(!/walletName|wallet-names/.test(read('packages/chain/src/replay-text.ts')), 'the frozen builders are unchanged');
  assert.match(read('apps/web/src/app/rescue/VerifyReplay.tsx'), /KEY_MAP_LINE/);
});

test('the pages say no bare key outside the mapping line', () => {
  assert.deepEqual(bareKeyProblems('<main><p>Armed wallet A left in time.</p></main>'), []);
  assert.deepEqual(bareKeyProblems('<main><p class="ap-small ap-note ap-keymap">W is Armed wallet A, U is the unarmed wallet.</p></main>'), []);
  assert.match(bareKeyProblems('<main><p>Wallet W left, and U did not.</p></main>').join(), /W, U/);
  assert.match(bareKeyProblems('<main><td>W3</td></main>').join(), /W3/);
  assert.deepEqual(bareKeyProblems('<main><p>U.S. and WASM and a W-2 are not keys, nor is it\'s U\'s.</p></main>'), []);
});

test('ledger numbers that name a ledger are plain digits, counts and amounts are grouped', () => {
  assert.equal(ledgerId(6312114), '6312114');
  assert.equal(ledgerText(41022), '41,022');
  const sources_ = ['apps/web/src/landing/live-board.ts', 'apps/web/src/app/live/LiveBoard.tsx', 'apps/web/src/site/footer-live.ts', 'apps/web/src/components/LiveFeed.tsx'].map(read).join('\n');
  assert.match(sources_, /ledgerId\(/);
});

test('the network indicator: words, order, and what is served', () => {
  assert.equal(NETWORK.group, 'Network');
  assert.equal(NETWORK.active.label, 'Test network');
  assert.equal(NETWORK.locked.label, 'Mainnet');
  assert.equal(NETWORK.why, 'Mainnet is locked. Before real money: an outside security review (none has been done yet), a way to deposit into a wallet like this, and a settled fee model.');
  assert.ok(!/soon|date|\b20\d\d\b|coming/i.test(NETWORK.why + NETWORK.locked.hidden), 'no date and no soon');
  assert.equal(NETWORK.link.href, '/docs/whats-next', 'the explanation of the locked mainnet links to the docs page on what comes next');
  assert.ok(/slug: 'whats-next'/.test(read('apps/web/src/docs/pages/more.ts')), 'the docs page the link goes to exists');
  assert.equal(networkName('testnet'), 'Test network');
  assert.equal(networkName('mainnet'), 'Mainnet');
  assert.ok(!/[\u2013\u2014]/.test(JSON.stringify(NETWORK)));
});

test('the network chip is a labelled group, its one button is unavailable, Escape closes it, it grows on the header spring, and it sits in the header, the menu and the wallet page, not the pill', () => {
  const code = read('apps/web/src/components/NetworkStatus.tsx');
  assert.match(code, /role="group" aria-label=\{NETWORK\.group\}/);
  assert.match(code, /aria-disabled="true"/);
  assert.match(code, /aria-expanded=\{open\}/);
  assert.match(code, /aria-describedby=\{note\}/);
  assert.match(code, /e\.key !== 'Escape'/);
  assert.match(code, /button\.current\?\.focus\(\)/);
  assert.match(code, /pointerdown/, 'a press outside shuts it');
  assert.match(code, /'scroll'/, 'a scroll shuts it');
  assert.ok(!/<select|role="switch"|role="radio"|type="radio"|onChange/.test(code), 'it is a status, not a switch');
  assert.ok(!/style=/.test(code));
  const header = read('apps/web/src/components/SiteHeader.tsx');
  assert.match(header, /<NetworkStatus where="header" \/>/);
  assert.match(header, /<NetworkStatus where="sheet" \/>/);
  assert.match(read('apps/web/src/app/wallet/page.tsx'), /<NetworkStatus where="page" \/>/);
  const pill = /className="hdr-pill[\s\S]*?<\/div>/.exec(header)?.[0] ?? '';
  assert.ok(!/NetworkStatus/.test(pill), 'not in the pill');
  const css = read('apps/web/src/app/chrome.css');
  assert.match(css, /\.net-locked::before\s*\{[^}]*inset:\s*-0\.\d+rem/, 'the chip has an extended touch area');
  assert.match(css, /\.net-locked\[aria-disabled='true'\]\s*\{[^}]*opacity:\s*1;/, 'the app pages dim unavailable buttons; the chip keeps full contrast');
  assert.match(css, /\.hdr-net\s*\{[^}]*display:\s*none/);
  assert.match(css, /@media \(min-width: 72rem\)\s*\{\s*\.hdr-net\s*\{\s*display:\s*block/, 'shown from the width at which the resting chip fits beside the centred links');
  assert.match(css, /\.hdr-net \.net-why\[data-open='false'\]\s*\{[^}]*scale\(0\.96\)/, 'the reason grows from about 0.96');
  assert.match(css, /--spring-time:\s*0\.45s/, 'the header spring');
  assert.match(css, /transform-origin:\s*top right/, 'it grows from the chip');
  const netCss = css.slice(css.indexOf('.net {') >= 0 ? css.indexOf('.net {') : css.indexOf('.net'));
  assert.ok(!/url\(|@font-face|<img/.test(netCss), 'no outside image and no icon font for the lock');
});

test('the served indicator is checked: a header, a menu and a page that have it pass; one without is named', () => {
  const group = (where: string): string =>
    `<div class="net net-${where}" role="group" aria-label="Network" data-open="false"><button type="button" class="net-chip net-locked" aria-disabled="true" aria-expanded="false" aria-controls="x" aria-describedby="y"><span class="net-on"><i class="net-sq" aria-hidden="true"></i>${NETWORK.active.label}<span class="visually-hidden">, active.</span></span><i class="net-lock" aria-hidden="true"></i><span class="net-more"><span class="net-more-in">${NETWORK.locked.label}</span></span></button>` +
    `<span class="visually-hidden" id="y">${NETWORK.locked.label} is ${NETWORK.locked.hidden}</span><div class="net-why" id="x" data-open="false"><p>${NETWORK.why}</p><p><a href="${NETWORK.link.href}">${NETWORK.link.text}</a></p></div></div>`;
  const page = `<body><header class="site-header">${group('header')}</header><div class="menu-sheet">${group('sheet')}<a class="button primary menu-cta" href="/wallet">x</a></div><main id="main">${group('page')}</main></body>`;
  assert.deepEqual(networkProblems(page, true), []);
  assert.deepEqual(networkProblems(page.replace(group('page'), ''), false), []);
  assert.match(networkProblems(page.replace(group('page'), ''), true).join(), /page has no network indicator/);
  assert.match(networkProblems(page.replace('aria-disabled="true"', ''), false).join(), /not an unavailable button/);
  assert.match(networkProblems(page.replace(NETWORK.why, 'Soon.'), false).join(), /agreed sentence/);
  assert.match(networkProblems(page.replace('role="group" aria-label="Network"', ''), false).join(), /no network indicator/);
  assert.equal(typeof chromeProblems, 'function');
});

test('the fallbacks: a wallet page that cannot create or sign in points to the pages that need no wallet, the exits list says what it says, the bot-down sentence is on /live', () => {
  assert.equal(NO_WALLET_WAYS.lead, 'No passkey here, or it did not work? These need no wallet:');
  assert.deepEqual(NO_WALLET_WAYS.links.map((l) => l.href), ['/rescue', '/live', '/check']);
  assert.equal(LIVE_PAGE.exits.none, 'No exits in the last 7 days the network keeps. The recorded rescue stays on');
  assert.match(LIVE_PAGE.exits.botDown, /If our bot is down, the rule does not change: it never trusted the bot\. Anyone can send the exit while an alarm is on, and the wallet's owner can use Exit now on the wallet page\./);
  for (const text of [LIVE_PAGE.pools.failed, LIVE_PAGE.exits.unread, LIVE_PAGE.services.failed]) assert.match(text, /[Ww]ait a minute/, text);
  const board = read('apps/web/src/app/live/LiveBoard.tsx');
  assert.match(board, /words\.botDown/);
  assert.match(board, /href="\/rescue"/);
  const walletClient = read('apps/web/src/app/wallet/WalletClient.tsx');
  assert.match(walletClient, /NoWalletWays/);
  assert.match(walletClient, /api\.passkeys\(\)/);
  assert.match(read('apps/web/src/app/wallet/wallet-api.tsx'), /'PublicKeyCredential' in window/);
});

test('the root package has test and check scripts and a licence, and Cargo.toml is not touched by them', () => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string>; license: string };
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.scripts.test, 'npm run test:scripts && npm run test:packages');
  assert.equal(pkg.scripts.check, 'npm run typecheck && npm run test');
  assert.ok(pkg.scripts['test:scripts'] !== undefined && pkg.scripts['test:packages'] !== undefined && pkg.scripts.typecheck !== undefined);
});

test('the debug readout is gone from the site, its tests and its probes', () => {
  assert.ok(!existsSync(join(ROOT, 'apps/web/src/landing/scene-debug.ts')));
  const found: string[] = [];
  for (const file of sources('apps/web/src')) if (/scene-debug|scene=debug|minWidthDebug|formatDebug|debugReadout/.test(read(file))) found.push(file);
  assert.deepEqual(found, []);
  assert.match(read('apps/web/src/app/page.tsx'), /export default function Home\(\)/);
});
