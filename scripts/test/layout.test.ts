import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../apps/web/src/app/base.css', import.meta.url), 'utf8');
const landing = readFileSync(new URL('../../apps/web/src/app/landing.css', import.meta.url), 'utf8');

/** The declarations of every rule whose selector list contains `selector` exactly. */
function declarationsOf(source: string, selector: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) out.push((match[2] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''));
  }
  return out;
}
const breaks = (source: string, selector: string): boolean => declarationsOf(source, selector).some((d) => /overflow-wrap:\s*anywhere/.test(d));

test('long unbroken strings (contract addresses, transaction hashes) break wherever they must, in the page column and in every element that holds text', () => {
  // the page column and the header: every paragraph, link and label inside them inherits it
  assert.ok(breaks(css, 'main'), 'main breaks long strings');
  assert.ok(breaks(css, '.site-header'), 'the header breaks long strings');
  for (const selector of ['code', 'li', 'td', 'label', 'h1']) assert.ok(breaks(css, selector), `${selector} breaks long strings`);
});

test('no rule makes the page itself scroll sideways or hides its overflow (that would break the pinned stage), and wide things scroll in their own box', () => {
  for (const selector of ['html', 'body', 'main', 'main.landing']) {
    for (const d of [...declarationsOf(css, selector), ...declarationsOf(landing, selector)]) assert.ok(!/overflow(-x|-y)?:/.test(d), `${selector} sets overflow: ${d.trim()}`);
  }
  assert.ok(declarationsOf(css, 'pre').some((d) => /overflow-x:\s*auto/.test(d)), 'a pre scrolls inside itself');
  assert.ok(declarationsOf(css, '.table-scroll').some((d) => /overflow-x:\s*auto/.test(d)), 'a table scrolls inside its box');
  assert.ok(declarationsOf(css, 'textarea').length > 0 && declarationsOf(css, 'input').some((d) => /max-width:\s*100%/.test(d)), 'a form field is never wider than the page');
  // the landing scene's ancestors keep sticky working: nothing around the stage has overflow, a transform or containment
  for (const d of [...declarationsOf(landing, '.scene'), ...declarationsOf(landing, '.home-rest')]) assert.ok(!/overflow|transform|contain:|will-change/.test(d), `an ancestor of the stage has: ${d.trim()}`);
});

test('the pages that show a table put it in a box that scrolls', () => {
  for (const file of ['../../apps/web/src/app/replay/page.tsx', '../../apps/web/src/app/s/[address]/StatusClient.tsx']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(/<div className="table-scroll">\s*<table>/.test(source), `${file} has a bare table`);
  }
});
