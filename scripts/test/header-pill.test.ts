// Round 7.7b: the pill's button sat outside the pill because the network chip, hidden in the pill with visibility, still took its room in the header's row. What can be held without a
// browser: the chip's box shrinks with the morph and is gone before the pill, the row of the pill holds nothing else, and the browser guard exists with every width and page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../apps/web/src/app/chrome.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const header = readFileSync(new URL('../../apps/web/src/components/SiteHeader.tsx', import.meta.url), 'utf8');
const rule = (selector: string): string => new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';

test('the chip takes room in the header only as far as the header is full: its box is width and margin times a factor that reaches zero before the pill', () => {
  const net = rule('.hdr-net');
  assert.match(net, /--net-k:\s*max\(0,\s*calc\(1 - var\(--hp\) \* 2\.4\)\)/, 'the factor is 1 in the full header and 0 from hp 0.42');
  assert.match(net, /width:\s*calc\(var\(--net-k\) \* var\(--net-w\)\)/);
  assert.match(net, /margin-right:\s*calc\(var\(--net-k\) \* var\(--net-gap\)\)/);
  assert.match(net, /flex:\s*none/);
  // it is on show only while it fits: gone by hp 0.025, before the bar has narrowed far enough for the links to meet it
  assert.match(net, /opacity:\s*calc\(1 - var\(--hp\) \* 40\)/);
  // the chip does not hold the box open: it is anchored to the box's right edge and keeps its own width
  assert.match(rule('.hdr-net .net'), /position:\s*absolute;[^}]*right:\s*0/);
  assert.match(rule('.hdr-net .net-chip'), /min-width:\s*var\(--net-w\)/);
  // the visibility rule alone is not what keeps it out of the row
  assert.match(css, /\.site-header\[data-pill='true'\] \.hdr-net\s*\{\s*visibility:\s*hidden/);
  // the gap between the chip and the button is its margin, not the row's gap (a gap would stay in the pill)
  assert.match(css, /@media \(min-width: 72rem\)\s*\{\s*\.hdr-net\s*\{\s*display:\s*block;?\s*\}\s*\.hdr-actions\s*\{\s*gap:\s*0;/);
  assert.match(css, /--net-w:\s*9\.5rem/);
});

test('the pill is wordmark and button: the header bar has no fixed-width child besides them, and the pill keeps its own padding', () => {
  const bar = rule('.hdr-bar');
  assert.match(bar, /justify-content:\s*space-between/);
  assert.match(bar, /padding-inline:\s*calc\(\(1 - var\(--hp\)\) \* var\(--hdr-pad\) \+ var\(--hp\) \* 0\.75rem\) calc\(\(1 - var\(--hp\)\) \* var\(--hdr-pad\) \+ var\(--hp\) \* 0\.5rem\)/);
  // the children of the row: the wordmark, the links (out of the row), and the actions (chip, button, menu button)
  assert.match(header, /<div className="hdr-actions">\s*<div className="hdr-net">[\s\S]*?<\/div>\s*<a className="button primary hdr-cta"/);
  assert.match(rule('.hdr-nav'), /position:\s*absolute/);
});

test('the browser guard exists: every width, every page, full, pill, sampled morph, chip closed, hovered and open, menu open', () => {
  const guard = readFileSync(new URL('../../../tools/review/header-guard.mjs', import.meta.url), 'utf8');
  for (const w of [320, 360, 384, 768, 1024, 1152, 1280, 1312, 1366, 1440, 1920]) assert.ok(guard.includes(String(w)), `width ${w}`);
  for (const page of ["'/'", "'/wallet'", "'/check'", "'/rescue'", "'/live'", "'/passkey-check'", 'no-such-page']) assert.ok(guard.includes(page), page);
  for (const word of ['chip hovered', 'chip open', 'morph at', 'coming back up', 'menu open', 'overlap', 'inner padding']) assert.ok(guard.includes(word), word);
  assert.match(guard, /checkOrigin\(args\.url\)/, 'local build only');
  assert.match(guard, /process\.exit\(1\)/);
  assert.ok(!/[\u2013\u2014]/.test(guard));
});
