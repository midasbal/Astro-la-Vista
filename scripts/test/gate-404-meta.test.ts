// /passkey-check, the 404 and the page metadata: the words are checked, and the sources keep their rules.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHECK_WORDS, GATE_PAGE, checkWords, flagWords, gateError, standing } from '../../apps/web/src/landing/gate-page.ts';
import type { GateFacts } from '../../apps/web/src/landing/gate-page.ts';
import { NOT_FOUND } from '../../apps/web/src/landing/not-found.ts';
import { PREVIEW, pageMeta } from '../../apps/web/src/lib/meta.ts';
import { canonicalPathOf, metaProblems, previewImageProblems } from '../check-site.ts';

const WEB = join(import.meta.dirname, '../../apps/web');
const read = (path: string): string => readFileSync(join(WEB, path), 'utf8');
const base: GateFacts = { host: { allowed: true, name: 'astro-la-vista.vercel.app' }, api: true, busy: undefined, created: false, signed: undefined, problem: undefined };
const err = (name: string) => Object.assign(new Error('raw browser text that must never be shown'), { name });

test('every state of the passkey check says what it means and what to do next', () => {
  const states: Array<[string, GateFacts, RegExp, RegExp]> = [
    ['reading the host', { ...base, host: undefined }, /Reading where/, /moment/],
    ['passkeys switched off on this host', { ...base, host: { allowed: false, name: '127.0.0.1:3057' } }, /switched off on 127\.0\.0\.1:3057/, /official site/],
    ['no passkey interface', { ...base, api: false }, /cannot make passkeys/, /Safari, Chrome, Edge or Firefox/],
    ['ready', base, /offers passkeys/, /Press "Create passkey"/],
    ['making the passkey', { ...base, busy: 'create' }, /Waiting for your device to make/, /screen lock/],
    ['made', { ...base, created: true }, /was made on this device/, /step 2/],
    ['signing', { ...base, created: true, busy: 'sign' }, /Waiting for your device to sign/, /screen lock/],
    ['verified', { ...base, created: true, signed: { verified: true, failed: [] } }, /can hold a passkey and use it/, /enter the app/],
    ['not verified', { ...base, created: true, signed: { verified: false, failed: ['the signature itself'] } }, /could not confirm the signature/, /the signature itself.*another browser or device/],
    ['a step failed', { ...base, problem: gateError(err('NotAllowedError'), 'create') }, /cancelled, refused or timed out/, /under the button/],
  ];
  for (const [name, facts, headline, next] of states) {
    const s = standing(facts);
    assert.match(s.headline, headline, name);
    assert.match(s.next, next, name);
    assert.ok(!/NotAllowed|DOMException|Error\(/.test(`${s.headline} ${s.next}`), name);
  }
  assert.equal(standing({ ...base, created: true, signed: { verified: true, failed: [] } }).link?.href, '/wallet');
  assert.equal(standing({ ...base, created: true, signed: { verified: true, failed: [] } }).tone, 'quiet');
});

test('browser failures are said in plain words with a next step, and the browser\'s own text is never shown', () => {
  for (const name of ['NotAllowedError', 'NotSupportedError', 'SecurityError', 'InvalidStateError', 'AbortError', 'Whatever']) {
    for (const step of ['create', 'sign'] as const) {
      const said = gateError(err(name), step);
      assert.ok(said.text.length > 20 && said.next.length > 10, name);
      assert.ok(!/raw browser text|Error\b/.test(`${said.text} ${said.next}`), name);
    }
  }
  assert.match(gateError(err('NotAllowedError'), 'create').next, /no screen lock|screen lock/);
  assert.match(gateError(err('NotSupportedError'), 'create').next, /screen lock/);
  assert.match(gateError(new Error('Passkeys are not allowed on this host.'), 'create').text, /switched off/);
  assert.match(gateError(new Error('x'), 'ledger').next, /connection/);
});

test('the checks and flags are named for a person', () => {
  for (const name of ['client data type', 'challenge', 'origin', 'rp id hash', 'user presence or verification flag', 'signature']) assert.ok(CHECK_WORDS[name], name);
  assert.deepEqual(checkWords(['origin', 'signature']), ['the address of this page', 'the signature itself']);
  assert.equal(flagWords({ up: true, uv: true, be: false, bs: false }).length, 4);
  assert.match(flagWords({ up: true, uv: false, be: true, bs: true })[1]?.value ?? '', /^No: nothing proved/);
});

test('the gate keeps what it checks: the same calls, the result line and its fields, and no raw error is rendered', () => {
  const client = read('src/app/passkey-check/GateClient.tsx');
  for (const call of ['navigator.credentials.create', 'navigator.credentials.get', "{ type: 'public-key', alg: -7 }", "userVerification: 'required'", "residentKey: 'required'", 'derToCompactLowS', "crypto.subtle.verify", 'getLatestLedger', 'rpIdFor(window.location)']) assert.ok(client.includes(call), call);
  for (const field of ['`host=', '`rpid=', '`create=', 'cred=', 'addr=', '`sign=', 'up=', '`rpc=', '`api=']) assert.ok(client.includes(field), field);
  assert.ok(!/describeError/.test(client), 'the browser error text is not shown');
  const view = read('src/app/passkey-check/GateView.tsx');
  assert.match(view, /aria-label="Result line"/);
  assert.ok(!/<button[^>]*\bdisabled\b/.test(view), 'a button that waits says why (ActionButtons)');
  assert.match(read('src/app/passkey-check/page.tsx'), /<main id="main" className="ap-page">/);
  assert.equal(GATE_PAGE.heading.text, 'Can this device hold a passkey?');
});

test('the 404: one heading, one plain line, the four ways on, decoration hidden, no canonical address', () => {
  assert.equal(NOT_FOUND.ways.map((w) => w.href).join(), '/,/wallet,/check,/rescue');
  assert.equal(NOT_FOUND.heading.text, 'There is no page here.');
  const source = read('src/app/not-found.tsx');
  assert.match(source, /<main id="main" className="ap-page">/);
  assert.match(source, /className="ap-gapfield" aria-hidden="true"/);
  assert.ok(!/style=/.test(source));
  const meta = pageMeta({ title: 'Page not found', description: 'x'.repeat(50) });
  assert.equal(meta.alternates, undefined);
  assert.equal((meta.openGraph as { url?: string }).url, undefined);
});

test('pageMeta: a title, a description, a canonical address, Open Graph and Twitter tags with the preview image of ours', () => {
  const m = pageMeta({ title: 'Your wallet', description: 'd'.repeat(50), path: '/wallet' });
  assert.equal(m.title, 'Your wallet');
  assert.equal(m.alternates?.canonical, '/wallet');
  const og = m.openGraph as { title: string; url: string; images: Array<{ url: string; width: number; height: number }> };
  assert.equal(og.title, 'Your wallet · Astro la Vista');
  assert.equal(og.url, '/wallet');
  assert.deepEqual([og.images[0]?.url, og.images[0]?.width, og.images[0]?.height], ['/preview.png', 1200, 630]);
  assert.equal((m.twitter as { card: string }).card, 'summary_large_image');
  assert.deepEqual(pageMeta({ title: 'Astro la Vista', description: 'd'.repeat(50), path: '/', absolute: true }).title, { absolute: 'Astro la Vista' });
  assert.ok(!/[\u2013\u2014]/.test(PREVIEW.alt));
  assert.match(read('src/app/layout.tsx'), /metadataBase: siteBase\(\)/);
});

const good = (path: string, title = 'Your wallet · Astro la Vista') => {
  const origin = 'https://astro-la-vista.vercel.app';
  const d = 'A description that is long enough to be a real one.';
  return [
    `<title>${title}</title><meta name="description" content="${d}"/>`,
    `<link rel="canonical" href="${origin}${path === '/' ? '' : path}"/>`,
    `<meta property="og:title" content="${title}"/><meta property="og:description" content="${d}"/><meta property="og:url" content="${origin}${path === '/' ? '' : path}"/>`,
    `<meta property="og:image" content="${origin}/preview.png"/><meta property="og:image:width" content="1200"/><meta property="og:image:height" content="630"/><meta property="og:image:alt" content="A described image of ours"/><meta property="og:type" content="website"/>`,
    `<meta name="twitter:card" content="summary_large_image"/><meta name="twitter:title" content="${title}"/><meta name="twitter:description" content="${d}"/><meta name="twitter:image" content="${origin}/preview.png"/>`,
  ].join('');
};

test('check-site: a page with every tag passes, and each missing or outside tag is named', () => {
  assert.deepEqual(metaProblems(good('/wallet'), '/wallet'), []);
  assert.match(metaProblems(good('/wallet').replace(/<link rel="canonical"[^>]*>/, ''), '/wallet').join(), /canonical/);
  assert.match(metaProblems(good('/wallet').replace('og:image" content="https://astro-la-vista.vercel.app', 'og:image" content="https://example.com'), '/wallet').join(), /og:image is https:\/\/example\.com/);
  assert.match(metaProblems(good('/wallet').replace('twitter:card" content="summary_large_image"', 'twitter:card" content="summary"'), '/wallet').join(), /twitter:card/);
  assert.match(metaProblems(good('/wallet').replace(/<meta name="description"[^>]*>/, ''), '/wallet').join(), /description/);
  assert.match(metaProblems(good('/wallet').replace('<link rel="canonical" href="https://astro-la-vista.vercel.app/wallet"', '<link rel="canonical" href="https://astro-la-vista.vercel.app/live"'), '/wallet').join(), /canonical address is/);
  assert.deepEqual(metaProblems(good('/wallet').replace(/<link rel="canonical"[^>]*>/, '').replace(/<meta property="og:url"[^>]*>/, ''), undefined, undefined, true), []);
  assert.equal(canonicalPathOf('/?scene=debug'), '/');
  assert.equal(canonicalPathOf('/check/not-an-address'), '/check');
  assert.equal(canonicalPathOf(`/check/C${'A'.repeat(55)}?stack=stack2`), `/check/C${'A'.repeat(55)}`);
});

test('the preview image file: a 1200 by 630 PNG of ours, small, with the checks that name what is wrong', () => {
  const bytes = new Uint8Array(readFileSync(join(WEB, 'public/preview.png')));
  assert.deepEqual(previewImageProblems(bytes, 'image/png'), []);
  assert.match(previewImageProblems(bytes, 'text/html').join(), /expected image\/png/);
  assert.match(previewImageProblems(new Uint8Array([1, 2, 3]), 'image/png').join(), /not a PNG/);
  assert.ok(statSync(join(WEB, 'public/preview.png')).size < 300 * 1024);
  assert.deepEqual(readdirSync(join(WEB, 'public')), ['preview.png']);
});

test('every page has metadata made by pageMeta, with its own path', () => {
  const pages: Array<[string, string]> = [['src/app/page.tsx', "path: '/'"], ['src/app/wallet/page.tsx', "path: '/wallet'"], ['src/app/check/page.tsx', "path: '/check'"], ['src/app/rescue/page.tsx', "path: '/rescue'"], ['src/app/live/page.tsx', "path: '/live'"], ['src/app/passkey-check/page.tsx', "path: '/passkey-check'"]];
  for (const [file, path] of pages) assert.ok(read(file).includes('pageMeta(') && read(file).includes(path), file);
  assert.match(read('src/app/check/[address]/page.tsx'), /generateMetadata/);
  assert.match(read('src/app/not-found.tsx'), /pageMeta\(/);
});

test('touch targets: the header controls and the stand-alone links get an invisible area of at least 44 px, without changing their drawn size', () => {
  const chrome = read('src/app/chrome.css');
  assert.match(chrome, /\.hdr-brand::after \{\s*inset: -0\.65rem -0\.25rem;/);
  assert.match(chrome, /\.hdr-cta\.button::before \{\s*inset: -0\.5rem 0;/);
  assert.match(chrome, /\.hdr-menu-btn::after \{\s*inset: -0\.3rem;/);
  const landing = read('src/app/landing.css');
  assert.match(landing, /\.quiet-link::before,\s*\.story-links a::before \{[^}]*inset: -0\.6rem -0\.2rem;/);
  assert.match(read('src/app/app.css'), /\.ap-address a \{[^}]*min-height: 2\.75rem;/);
});

test('the pages that need no chain code do not load it: the explorer links are their own module, and the passkey check loads the Stellar libraries when a button needs them', () => {
  assert.match(read('src/lib/links.ts'), /export const txUrl/);
  for (const file of ['src/components/LiveFeed.tsx', 'src/components/app/Notices.tsx']) assert.ok(!/lib\/client\.ts/.test(read(file)), `${file} must not import lib/client.ts`);
  const gate = read('src/app/passkey-check/GateClient.tsx');
  assert.match(gate, /await import\('@astro\/chain\/deployer'\)/);
  assert.match(gate, /await import\('@astro\/chain'\)/);
  assert.ok(!/^import .*from '@astro\/chain'/m.test(gate), 'no static import of the chain package');
  assert.ok(!/from '\.\.\/wallet\//.test(read('src/app/passkey-check/GateView.tsx')), 'the gate does not import the wallet page code');
});
