import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STATIC_HEADERS, buildCsp } from '@astro/chain';
import { HERO } from '../../apps/web/src/landing/copy.ts';
import { assetProblems, checkSite, landingProblems, headerProblems, jsonProblems, liveBundleReport, markupProblems, scriptUrls } from '../check-site.ts';

const good = (nonce: string): Headers => {
  const headers = new Headers(STATIC_HEADERS.map((h) => [h.key, h.value] as [string, string]));
  headers.set('Content-Security-Policy', buildCsp({ nonce, development: false }));
  return headers;
};

test('correct headers produce no problem; a missing, changed or loosened header does', () => {
  assert.deepEqual(headerProblems(good('bm9uY2UtMTIzNDU2Nzg5'), false), []);
  const missing = good('bm9uY2UtMTIzNDU2Nzg5');
  missing.delete('Referrer-Policy');
  assert.equal(headerProblems(missing, false).length, 1);
  const loose = good('bm9uY2UtMTIzNDU2Nzg5');
  loose.set('Content-Security-Policy', loose.get('Content-Security-Policy')!.replace("object-src 'none'", "object-src 'self'"));
  assert.ok(headerProblems(loose, false).length > 0);
  const powered = good('bm9uY2UtMTIzNDU2Nzg5');
  powered.set('X-Powered-By', 'Next.js');
  assert.equal(headerProblems(powered, false).length, 1);
});

test('the checker finds a reused nonce and an inline script without one', async () => {
  const same = async () => new Response('<html></html>', { status: 200, headers: good('c2FtZS1ub25jZS0xMjM0NTY=') });
  const reports = await checkSite('http://x.test/', false, same as typeof fetch);
  assert.ok(reports.flatMap((r) => r.problems).some((p) => p.includes('nonce was used before')));
  let n = 0;
  const bare = async () => new Response('<script>alert(1)</script>', { status: 200, headers: good(`bm9uY2UtMTIzNDU2Nzg5${n++}`) });
  assert.ok((await checkSite('http://x.test/', false, bare as typeof fetch)).flatMap((r) => r.problems).some((p) => p.includes('no nonce')));
});

test('markup check: scripts and links must be ours and carry this request nonce; no inline style', () => {
  const base = 'https://astro-la-vista.vercel.app/';
  const n = 'bm9uY2UtMTIzNDU2Nzg5';
  assert.deepEqual(markupProblems(`<link rel="stylesheet" href="/a.css" nonce="${n}"/><script src="/a.js" nonce="${n}" async=""></script><script nonce="${n}">1</script>`, n, base), []);
  const bad = [
    '<script src="https://evil.example/x.js" nonce="NN"></script>',
    '<script src="https://vercel.app.evil.example/x.js" nonce="NN"></script>',
    '<script src="//evil.example/x.js" nonce="NN"></script>',
    "<script src='https://evil.vercel.app/x.js' nonce='NN'></script>",
    '<script src=https://evil.example/x.js nonce=NN></script>',
    '<script src="/a.js"></script>',
    '<script src="/a.js" data-nonce="NN"></script>',
    '<script src="/a.js" nonce="other"></script>',
    '<link rel="stylesheet" href="/a.css"/>',
    '<link rel="stylesheet" href="https://fonts.example/a.css" nonce="NN"/>',
    '<style>a{}</style>',
    '<div style="color:red">x</div>',
  ];
  for (const html of bad) assert.ok(markupProblems(html.replaceAll('NN', n), n, base).length > 0, html);
});

test('script urls: same-origin script elements and script preloads only, once each', () => {
  const base = 'https://astro-la-vista.vercel.app/gate';
  const html = '<link rel="preload" as="script" href="/_next/static/chunks/a.js"/><script src="/_next/static/chunks/a.js" async=""></script>'
    + '<script src="/_next/static/chunks/b.js?dpl=1"></script><script src="https://evil.example/c.js"></script><link rel="stylesheet" href="/x.css"/><script>1</script>';
  assert.deepEqual(scriptUrls(html, base), ['https://astro-la-vista.vercel.app/_next/static/chunks/a.js', 'https://astro-la-vista.vercel.app/_next/static/chunks/b.js?dpl=1']);
});

const served = (files: Record<string, string>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const text = files[new URL(String(input)).pathname];
    return text === undefined ? new Response('no', { status: 404 }) : new Response(text, { status: 200 });
  }) as typeof fetch;

test('live bundle: passes with the host rule present and no localhost beside it', async () => {
  const report = await liveBundleReport(['https://x.test/a.js', 'https://x.test/b.js'], served({ '/a.js': 'let b="astro-la-vista.vercel.app";', '/b.js': 'function url(){if("localhost"===s.host)s.host=""}' }));
  assert.deepEqual(report.problems, []);
  assert.match(report.path, /2 chunks, 1 with the host rule/);
});

test('live bundle: fails when no chunk holds the host rule, when localhost sits beside it, and when a chunk cannot be fetched', async () => {
  assert.ok((await liveBundleReport(['https://x.test/a.js'], served({ '/a.js': 'var a=1' }))).problems.some((p) => p.includes('cannot see the host rule')));
  assert.ok((await liveBundleReport([], served({}))).problems.some((p) => p.includes('cannot see the host rule')));
  // a secret key in a live client chunk fails the live check
  const leaked = await liveBundleReport(['https://x.test/a.js'], served({ '/a.js': `let h="astro-la-vista.vercel.app";let k="S${'C'.repeat(55)}";` }));
  assert.ok(leaked.problems.some((p) => p.includes('a stellar secret key shape')));
  const tampered = 'function h(l){return"astro-la-vista.vercel.app"===l.hostname?"canonical":"localhost"===l.hostname?"development":"other"}';
  assert.ok((await liveBundleReport(['https://x.test/a.js'], served({ '/a.js': tampered }))).problems.some((p) => p.includes('development rule')));
  assert.ok((await liveBundleReport(['https://x.test/missing.js'], served({}))).problems.some((p) => p.includes('status 404')));
});

test('the board answer must be JSON with the board lists: a wrong type, a body that is not JSON and a JSON that is not a board are each a problem', () => {
  const board = JSON.stringify({ stacks: [], bot: { state: 'ok', text: 'x' }, problems: [] });
  assert.deepEqual(jsonProblems('application/json; charset=utf-8', board), []);
  assert.match(jsonProblems('text/html', board).join(), /expected application\/json/);
  assert.match(jsonProblems(null, board).join(), /missing/);
  assert.match(jsonProblems('application/json', '<html>').join(), /not JSON/);
  assert.match(jsonProblems('application/json', '{"a":1}').join(), /not a board/);
  assert.match(jsonProblems('application/json', 'null').join(), /not a board/);
});

test('the site check asks for /api/board and expects JSON from it', async () => {
  const seen: string[] = [];
  let n = 0;
  const fake = (async (url: URL) => {
    seen.push(url.pathname);
    const json = url.pathname === '/api/board';
    const headers = good(`bm9uY2UtMTIzNDU2Nzg5${n++}`);
    if (json) headers.set('content-type', 'text/html');
    return new Response(json ? '{}' : '<html></html>', { status: url.pathname === '/no-such-page' ? 404 : 200, headers });
  }) as unknown as typeof fetch;
  const reports = await checkSite('http://x.test/', false, fake);
  assert.ok(seen.includes('/api/board'));
  const board = reports.find((r) => r.path === '/api/board');
  assert.ok(board !== undefined && board.problems.some((p) => p.includes('expected application/json')) && board.problems.some((p) => p.includes('not a board')));
});

test('assets: the page must name icons and fonts that are served as such, and no font may hide text while it loads', async () => {
  const base = 'https://x.test/';
  const page = '<link rel="stylesheet" href="/s/a.css"/><link rel="icon" href="/favicon.ico" sizes="48x48"/><link rel="apple-touch-icon" href="/apple-icon.png"/>';
  const face = (display: string) => `@font-face{font-family:a;src:url(../m/a.woff2)format("woff2");font-display:${display}}`.repeat(3);
  const files = (sheet: string, iconType = 'image/png', fontType = 'font/woff2'): typeof fetch =>
    (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path === '/s/a.css') return new Response(sheet, { status: 200, headers: { 'content-type': 'text/css' } });
      if (path === '/m/a.woff2') return new Response('f', { status: 200, headers: { 'content-type': fontType } });
      if (path === '/favicon.ico' || path === '/apple-icon.png') return new Response('i', { status: 200, headers: { 'content-type': iconType } });
      return new Response('no', { status: 404 });
    }) as typeof fetch;
  assert.deepEqual(await assetProblems(page, base, files(face('swap'))), []);
  assert.deepEqual(await assetProblems(page, base, files(face('optional'))), []);
  assert.match((await assetProblems(page, base, files(face('block')))).join(), /font-display block/);
  assert.match((await assetProblems(page, base, files(face('swap').replaceAll('font-display:swap', '')))).join(), /font-display unset/);
  assert.match((await assetProblems(page, base, files(face('swap'), 'text/html'))).join(), /expected an image/);
  assert.match((await assetProblems(page, base, files(face('swap'), 'image/png', 'text/html'))).join(), /expected font\/woff2/);
  assert.match((await assetProblems(page, base, files(face('swap').slice(0, 80)))).join(), /declare 1 font/);
  assert.match((await assetProblems('<html></html>', base, files(face('swap')))).join(), /no icon[\s\S]*no Apple touch icon/);
  assert.match((await assetProblems(page.replace('/favicon.ico', '/missing.ico'), base, files(face('swap')))).join(), /missing\.ico: status 404/);
  assert.match((await assetProblems(page.replace('/s/a.css', 'https://evil.example/a.css'), base, files(face('swap')))).join(), /not from this origin/);
});

test('landing: one h1 with both lines, the second heading, the plain scene, hidden canvases, a title and a description', () => {
  const good = '<title>Astro la Vista</title><meta name="description" content="Your savings sit in a Blend lending pool and more words than forty characters"/>'
    + '<div class="scene" id="landing-scene" data-dissolve="off"><h1 data-dissolve-role="source"><span class="line">Out before<i class="baseline"></i></span> <span class="line accent">the borrow.<i></i></span></h1>'
    + `<p class="hero-sentence">${HERO.sentence}</p><p class="hero-plain">${HERO.plain}</p>`
    + '<h2 data-dissolve-role="target"><span class="line">The window was</span> <span class="line"><span class="accent">one</span> ledger.</span></h2><canvas class="scene-canvas" aria-hidden="true"></canvas></div>';
  assert.deepEqual(landingProblems(good), []);
  assert.match(landingProblems(good.replace('Out before', 'Out after')).join(), /expected "Out before the borrow."/);
  assert.match(landingProblems(good + '<h1>again</h1>').join(), /2 h1 headings/);
  assert.match(landingProblems(good.replace('data-dissolve="off"', 'data-dissolve="on"')).join(), /plain state/);
  assert.match(landingProblems(good.replace('aria-hidden="true"', '')).join(), /canvas is not hidden/);
  assert.match(landingProblems(good.replace(/<h2[\s\S]*<\/h2>/, '')).join(), /no heading/);
  assert.match(landingProblems(good.replace('The window was', 'The door was')).join(), /second heading reads/);
  assert.match(landingProblems(good.replace('<title>Astro la Vista</title>', '')).join(), /title/);
  assert.match(landingProblems(good.replace(/<meta[^>]*>/, '')).join(), /description/);
  // the hero sentence is the one in the copy file, and says exit alarms
  assert.ok(HERO.sentence.includes('If an exit alarm trips'));
  assert.deepEqual(landingProblems(good.replace("wallet's", 'wallet&#x27;s')), [], 'the server escapes the apostrophe');
  assert.match(landingProblems(good.replace('exit alarm', 'alarm')).join(), /hero sentence reads/);
  assert.match(landingProblems(good.replace(/<p class="hero-sentence">[\s\S]*?<\/p>/, '')).join(), /no sentence/);
  assert.match(landingProblems(good.replace(/<p class="hero-plain">[\s\S]*?<\/p>/, '')).join(), /no plain-words line/);
  assert.match(landingProblems(good.replace('smoke alarm', 'sprinkler')).join(), /plain line under the hero reads/);
  // the debug readout: absent from the ordinary page, present (and without a style attribute) for ?scene=debug
  const box = '<div class="scene-debug" id="scene-debug"><button type="button" class="scene-debug-tab">debug</button><pre class="scene-debug-body" hidden="">scene debug</pre></div>';
  assert.deepEqual(landingProblems(good + box, true), []);
  assert.match(landingProblems(good, true).join(), /debug readout is missing/);
  assert.match(landingProblems(good + box).join(), /debug readout is in the ordinary home page/);
  assert.match(landingProblems(good + box.replace('<pre ', '<pre style="color:red" '), true).join(), /style attribute/);
});
