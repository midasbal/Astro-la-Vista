import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STATIC_HEADERS, buildCsp } from '@astro/chain';
import { checkSite, headerProblems, markupProblems } from '../check-site.ts';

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
