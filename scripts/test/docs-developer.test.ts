// The Developer Docs say nothing the repository does not say. The code on the pages is copied from the sources by scripts/make-docs-source.ts into apps/web/src/docs/dev-source.ts;
// this renders it again and fails if the committed copy differs, checks that every excerpt is still the lines of its file at the line numbers shown, and checks every other
// fact of the six pages against the code: the constants, the harnesses, the test counts, the deployment record, the commands and their options, the variables, the policy
// errors, the headers, and every number the pages say.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALARMS, POLICY_ERRORS, STATIC_HEADERS, buildCsp } from '@astro/chain';
import { isPublicReplay } from '@astro/chain/replay';
import { EXCERPTS, build, excerptLines, render } from '../make-docs-source.ts';
import { SHOWN } from '../make-rule-source.ts';
import { buildDocs, searchIndex } from '../../apps/web/src/docs/registry.ts';
import { DEV } from '../../apps/web/src/docs/dev-source.ts';
import { parseInline, plainText } from '../../apps/web/src/docs/inline.ts';
import { ERROR_SITES } from '../../apps/web/src/docs/pages/dev-rule.ts';
import { CSP_WHY, HEADER_WHY, SENDER_ENV, SENDER_OPTIONS, cspDirectives } from '../../apps/web/src/docs/pages/dev-run.ts';
import { feeRows, xlmText } from '../../apps/web/src/docs/figures.ts';
import { DERIVED } from '../../apps/web/src/docs/pages/dev-util.ts';
import type { Block, DocsPage } from '../../apps/web/src/docs/types.ts';
import { DEV_SLUGS, strings } from './docs-strings.ts';

const root = new URL('../../', import.meta.url).pathname;
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const raw: unknown = JSON.parse(read('apps/web/src/replay/published.json'));
assert.ok(isPublicReplay(raw));
const { pages } = buildDocs(raw);
const dev = pages.filter((p) => p.group === 'developer');
const page = (slug: string): DocsPage => pages.find((p) => p.slug === slug) as DocsPage;

const blocksOf = (p: DocsPage): Block[] => p.sections.flatMap((s) => s.blocks);

test('the committed generated source is exactly what the sources make now', () => {
  assert.equal(read('apps/web/src/docs/dev-source.ts'), render(root), 'run: node scripts/make-docs-source.ts');
  assert.deepEqual(build(root), JSON.parse(JSON.stringify(DEV)), 'the module and the build agree');
});

test('the six developer pages, in the order of a reader who wants to understand it, then check it, then run it', () => {
  assert.deepEqual(dev.map((p) => p.slug), DEV_SLUGS);
  assert.deepEqual(dev.map((p) => p.nav), ['Architecture', 'Contracts and deployments', 'The exit rule in code', 'Verification', 'Run an exit sender', 'Security model']);
  for (const p of dev) {
    assert.equal(p.path, `/docs/${p.slug}`);
    assert.ok(p.sections.length >= 4, `${p.slug}: sections`);
    assert.ok(p.related.length >= 2 && p.related.every((r) => pages.some((q) => q.slug === r)), `${p.slug}: related pages exist`);
  }
});

test('every excerpt is the lines of its file at the line numbers it shows, and the page that shows it says so', () => {
  const shown = new Set<string>();
  for (const p of dev) for (const b of blocksOf(p)) if (b.kind === 'source') shown.add(b.id);
  assert.deepEqual([...shown].sort(), Object.keys(DEV.excerpts).sort(), 'every excerpt is on a page and every page names one that exists');
  assert.deepEqual(Object.keys(DEV.excerpts).sort(), EXCERPTS.map((e) => e.id).sort().concat(['decision-gates']).sort());
  for (const e of Object.values(DEV.excerpts)) {
    const file = join(root, e.file);
    assert.ok(existsSync(file), `${e.id}: ${e.file} exists`);
    const at = excerptLines(readFileSync(file, 'utf8'), e.from, e.to);
    assert.deepEqual([...e.lines], at, `${e.id}: lines ${e.from} to ${e.to} of ${e.file} drifted`);
    assert.ok(e.lines.length === e.to - e.from + 1 && e.lines.length <= 60, `${e.id}: a short excerpt, ${e.lines.length} lines`);
    assert.ok(e.lines.some((l) => l.trim() !== ''), `${e.id}: not empty`);
    assert.ok(!/[\u2013\u2014]/.test(e.lines.join('\n')), `${e.id}: a dash`);
  }
});

test('"the whole rule" is the very lines the landing page shows', () => {
  const e = DEV.excerpts['decision-gates'];
  assert.ok(e);
  assert.equal(e.file, SHOWN.file);
  assert.equal(e.from, SHOWN.from);
  assert.equal(e.to, SHOWN.to);
  const landing = read('apps/web/src/landing/rule-source.ts');
  for (const line of e.lines) assert.ok(landing.includes(JSON.stringify(line).slice(1, -1)) || line.trim() === '', `the landing shows: ${line}`);
});

test('the constants of the pages are the constants of the contracts, each at its line', () => {
  for (const c of Object.values(DEV.constants)) {
    const text = read(c.file).split('\n')[c.line - 1] ?? '';
    assert.match(text, new RegExp(`\\b${c.name}\\b`), `${c.name} is on line ${c.line} of ${c.file}`);
    assert.ok(text.replace(/_/g, '').includes(String(c.value)) || /[*+/]/.test(text), `${c.name} is ${c.value}: ${text.trim()}`);
  }
  for (const name of ['QUEUE_LIMIT', 'REFERENCE_MAX_AGE_SECS', 'REFERENCE_MAX_SKEW_SECS', 'POOL_PRICE_MAX_AGE_SECS', 'BAD_DEBT_MAX_AGE_LEDGERS', 'RECENT_LOSS_LEDGERS', 'DEBT_MATERIAL_BPS', 'DEFAULT_LINE', 'HEADROOM_TOKENS', 'MAX_RESERVES', 'MAX_GUARDED', 'MAX_REFERENCES']) assert.ok(DEV.constants[name], `${name} is on a page`);
  assert.equal(DERIVED.queuePercent, 30);
});

test('the proofs: the harnesses counted are the ones in proofs.rs, the central one is there, and the two calculations without a harness have none', () => {
  const exit = read(DEV.proofs.exitPolicyFile);
  const observer = read(DEV.proofs.observerFile);
  assert.equal(DEV.proofs.exitPolicy.length, (exit.match(/#\[kani::proof\]/g) ?? []).length);
  assert.equal(DEV.proofs.observer.length, (observer.match(/#\[kani::proof\]/g) ?? []).length);
  assert.ok(DEV.proofs.exitPolicy.some((h) => h.name === 'only_a_plain_withdrawal_to_the_owner_while_the_alarm_is_on_gets_through'));
  for (const h of DEV.proofs.exitPolicy) assert.ok((exit.split('\n')[h.line - 1] ?? '').startsWith(`fn ${h.name}(`), `${h.name} is on line ${h.line}`);
  for (const h of DEV.proofs.observer) assert.ok((observer.split('\n')[h.line - 1] ?? '').startsWith(`fn ${h.name}(`), `${h.name} is on line ${h.line}`);
  for (const name of ['auction_lot', 'threshold_after']) {
    assert.ok(!exit.includes(name), `a harness for ${name} would make the page wrong`);
  }
  const text = strings(page('verification')).join(' ');
  assert.match(text, /the auction lot and the backstop's threshold after an auction, have no harness/);
});

test('the test counts are the counts of the sources, and the contract sources have no upgrade path', () => {
  const count = (file: string, re: RegExp): number => (read(file).match(re) ?? []).length;
  const rustFiles = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? rustFiles(`${dir}/${e.name}`) : e.name.endsWith('.rs') ? [`${dir}/${e.name}`] : []));
  const key: Record<string, keyof typeof DEV.rustTests> = { 'exit-policy': 'exitPolicy', 'batch-helper': 'batchHelper', observer: 'observer', 'practice-market': 'practiceMarket' };
  for (const [dir, name] of Object.entries(key)) {
    const files = rustFiles(`contracts/${dir}`).filter((f) => !f.includes('/target/'));
    const tests = files.reduce((n, f) => n + count(f, /^\s*#\[test\]/gm), 0);
    const ignored = files.reduce((n, f) => n + count(f, /^\s*#\[ignore/gm), 0);
    assert.deepEqual(DEV.rustTests[name], { run: tests - ignored, ignored }, `${dir}: the tests counted`);
  }
  for (const name of ['exit-policy', 'batch-helper', 'observer', 'practice-market']) {
    const src = read(`contracts/${name}/src/lib.rs`);
    assert.ok(!/update_current_contract_wasm|upgrade\(/.test(src), `${name} has no upgrade call`);
  }
  assert.ok(DEV.tsTests.chain > 100 && DEV.tsTests.wallet > 50 && DEV.tsTests.sender > 50);
  const text = strings(page('verification')).join(' ');
  assert.ok(!/scripts and site[^.]*\d{3}/i.test(text), 'no count is given for the scripts');
});

test('the contracts: each id and hash is the deployment record\'s, each hash is 64 hex digits, and no contract has an administrator', () => {
  const manifest = JSON.parse(read('deployments/testnet.json')) as Record<string, unknown>;
  const flat = JSON.stringify(manifest);
  assert.equal(DEV.contracts.length, 4);
  for (const c of DEV.contracts) {
    assert.match(c.wasmHash, /^[0-9a-f]{64}$/);
    assert.ok(flat.includes(c.wasmHash), `${c.name}: the hash is in the record`);
    assert.ok(flat.includes(c.stack1), `${c.name}: Stack 1's address is in the record`);
    if (c.stack2 !== undefined) assert.ok(flat.includes(c.stack2), `${c.name}: Stack 2's address is in the record`);
    assert.ok(existsSync(join(root, c.dir, 'src/lib.rs')), `${c.name}: its source`);
  }
  for (const b of DEV.byHash) assert.ok(/^[0-9a-f]{64}$/.test(b.wasmHash) || (b.wasmHash === '' && b.stack1 !== undefined), `${b.name}: a hash, or an address when the hash is not recorded`);
  const text = strings(page('contracts-and-deployments')).join('\n');
  for (const c of DEV.contracts) assert.ok(text.includes(c.wasmHash), `${c.name}: the page shows the hash`);
  for (const id of ['no-admin-policy', 'no-admin-observer', 'no-admin-helper']) assert.ok(DEV.excerpts[id]);
});

test('the commands on the pages exist, with the options their scripts read', () => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  const found: string[] = [];
  for (const p of dev) {
    const lines: string[] = [];
    for (const b of blocksOf(p)) {
      if (b.kind === 'code') lines.push(...b.code.split('\n'));
      if (b.kind === 'records') b.items.forEach((i) => (i.fields ?? []).forEach((f) => lines.push(...[...f.value.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string))));
    }
    for (const line of lines) {
      const node = /^node scripts\/([\w-]+\.ts)(.*)$/.exec(line);
      const sh = /^sh scripts\/([\w-]+)(.*)$/.exec(line);
      const npm = /^npm run ([\w:-]+)$/.exec(line);
      if (node !== null || sh !== null) {
        const [, file, rest] = (node ?? sh) as RegExpExecArray;
        const path = `scripts/${file}`;
        assert.ok(existsSync(join(root, path)), `${p.slug}: ${line}: ${path} exists`);
        const source = read(path);
        for (const flag of (rest ?? '').match(/--[a-z-]+/g) ?? []) assert.ok(source.includes(`'${flag}'`) || source.includes(`"${flag}"`) || new RegExp(`\\[\\s*${flag}|"${flag}"|${flag}\\]`).test(source), `${p.slug}: ${path} reads ${flag}`);
        found.push(line);
      } else if (npm !== null) {
        assert.ok(pkg.scripts[npm[1] as string] !== undefined, `${p.slug}: ${line} is an npm script`);
        found.push(line);
      } else if (/^(npm ci|git clone|cd |cargo )/.test(line) || !/^(node|sh|npm) /.test(line)) continue;
      else assert.fail(`${p.slug}: a command nobody checked: ${line}`);
    }
  }
  assert.ok(found.length >= 10, `the pages show ${found.length} checked commands`);
  const verify = read('scripts/verify-replay.ts');
  assert.match(verify, /takes no arguments/);
  assert.match(strings(page('verification')).join(' '), /It takes no arguments and refuses any\./);
});

test('the open sender: the options of the page are the options of the script, the variables are read by the package', () => {
  const script = read('scripts/open-sender.ts');
  const parsed = [...(/export function parseArgs[\s\S]*?\n}\n/.exec(script)?.[0] ?? '').matchAll(/arg === '(--[a-z-]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(SENDER_OPTIONS.map((o) => o.flag).sort(), parsed);
  assert.match(script, /whole number from 1 to 8/);
  assert.match(script, /--key[^\n]*\n[^\n]*--sources|sources.*key|key.*sources/i);
  assert.equal(DEV.sender.sourcesMax, 8);
  assert.match(script, new RegExp(`pass < ${DEV.sender.onceMaxLedgers}`));
  const config = read('packages/sender/src/config.ts') + read('packages/chain/src/rpc.ts');
  for (const e of SENDER_ENV) assert.ok(config.includes(`'${e.name}'`) || config.includes(`env.${e.name}`) || config.includes(`['${e.name}']`), `${e.name} is read`);
  assert.deepEqual([...new Set(SENDER_ENV.map((e) => e.name))].length, SENDER_ENV.length);
  for (const name of SENDER_ENV) assert.ok(!/[A-Za-z0-9]{40,}/.test(name.shown), 'a variable has a name and a default, never a value');
  const page8 = strings(page('run-an-exit-sender')).join('\n');
  assert.ok(page8.includes(String(DEV.sender.capDefault)) && page8.includes(String(DEV.sender.hourXlm)));
  assert.ok(DEV.sender.concurrency === 16);
});

test('the policy errors: the page lists exactly the contract\'s errors, in its numbers, each with the site\'s meaning and a place it is raised', () => {
  const types = read('contracts/exit-policy/src/types.rs');
  const enumBody = /pub enum Error \{([\s\S]*?)\n\}/.exec(types)?.[1] ?? '';
  const errors = [...enumBody.matchAll(/^\s*(\w+) = (\d+),/gm)].map((m) => [Number(m[2]), m[1] as string] as const);
  assert.deepEqual(errors.map(([n]) => n), Object.keys(POLICY_ERRORS).map(Number));
  assert.deepEqual(errors.map(([, name]) => name), Object.values(POLICY_ERRORS).map((r) => r.name));
  assert.deepEqual(Object.keys(ERROR_SITES).map(Number), errors.map(([n]) => n));
  for (const [n, name] of errors) {
    const where = ERROR_SITES[n];
    assert.ok(where !== undefined, `${name} has a place`);
    const source = read(`contracts/exit-policy/src/${where.file}`);
    assert.ok(new RegExp(`Error::${name}\\b`).test(source) || new RegExp(`\\b${name}\\b`).test(source), `${name} is raised in ${where.file}`);
  }
  const text = strings(page('the-exit-rule-in-code')).join('\n');
  for (const r of Object.values(POLICY_ERRORS)) assert.ok(text.includes(r.text) && text.includes(r.name), `${r.name} is on the page with its meaning`);
  for (const n of [2, 3, 4, 5, 6, 7]) assert.ok(ALARMS[n] && text.includes((ALARMS[n] as { text: string }).text), `alarm ${n} is on the page`);
  assert.deepEqual(Object.keys(ALARMS).map(Number), [0, 2, 3, 4, 5, 6, 7]);
  // the order the alarms are read in: the diagram and the page say what evaluate does
  const evaluate = DEV.excerpts['evaluate'];
  assert.ok(evaluate);
  const body = evaluate.lines.join('\n');
  const at = (re: RegExp): number => body.search(re);
  assert.ok(at(/cover/i) >= 0 && at(/cover/i) < at(/loss|share/i), 'cover is read first, then losses');
});

test('the content security policy: every directive and header the server sends is explained, and nothing else is', () => {
  const made = cspDirectives().map((d) => d.name).sort();
  assert.deepEqual(Object.keys(CSP_WHY).sort(), made);
  assert.deepEqual(Object.keys(HEADER_WHY).sort(), STATIC_HEADERS.map((h) => h.key).sort());
  const csp = buildCsp({ nonce: 'AAAAAAAAAAAAAAAAAAAAAA==', development: false });
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
  const text = strings(page('security-model')).join('\n');
  for (const d of cspDirectives()) assert.ok(text.includes(d.name), `${d.name} is on the page`);
  assert.ok(!/AAAAAAAAAAAAAAAAAAAAAA/.test(text) && text.includes('NONCE'), 'the nonce is a placeholder on the page');
});

test('every number of the developer pages is one the sources, the record or a small count give', () => {
  const allowed = new Set<string>();
  const add = (...values: (string | number)[]): void => values.forEach((v) => allowed.add(String(v)));
  add(...Array.from({ length: 11 }, (_, i) => i), 16, 20, 30, 15, 24, 32, 64, 100, 1000);
  for (const c of Object.values(DEV.constants)) add(c.value, c.value.toLocaleString('en-US'), c.line);
  add(DERIVED.queuePercent, DERIVED.livenessMinutes, DERIVED.exitCeilingXlm, DERIVED.afterVerdictXlm);
  const s = DEV.sender;
  for (const v of [s.capDefault, s.capMax, s.hourXlm, s.dayXlm, s.perWalletPerHour, s.floorXlm, s.concurrency, s.sourcesMax, s.onceMaxLedgers, s.livenessSec]) add(v, v.toLocaleString('en-US'));
  for (const v of Object.values(DEV.live)) add(v, v.toLocaleString('en-US'));
  for (const v of Object.values(DEV.rustTests)) add(v.run, v.ignored);
  add(DEV.rustTests.exitPolicy.run + DEV.rustTests.batchHelper.run + DEV.rustTests.observer.run + DEV.rustTests.practiceMarket.run);
  add(DEV.tsTests.chain, DEV.tsTests.wallet, DEV.tsTests.sender, DEV.tsTests.chain + DEV.tsTests.wallet + DEV.tsTests.sender);
  add(DEV.proofs.exitPolicy.length, DEV.proofs.observer.length, DEV.proofs.exitPolicy.length + DEV.proofs.observer.length, DEV.proveTimeoutSecs);
  for (const h of [...DEV.proofs.exitPolicy, ...DEV.proofs.observer]) add(h.line);
  for (const e of Object.values(DEV.excerpts)) add(e.from, e.to, e.lines.length);
  for (const c of DEV.contracts) add(c.wasmBytes, c.wasmBytes.toLocaleString('en-US'), c.deployedAtLedger, c.deployedAtLedger.toLocaleString('en-US'));
  add(DEV.toolchain.stellarCli, DEV.toolchain.rustc, DEV.toolchain.node, DEV.toolchain.stellarSdk, DEV.toolchain.node.replace(/^v/, ''), DEV.toolchain.node.replace(/^v/, '').split('.')[0] as string);
  for (const v of Object.values(DEV.ceilings)) add(v);
  for (const row of feeRows()) add(xlmText(row.fee), xlmText(row.ceiling, true), xlmText(row.ceiling, true).replace(/\.00$/, ''), row.fee.toLocaleString('en-US'));
  const unknown = new Set<string>();
  for (const p of dev) for (const text of strings(p)) {
    // hashes, addresses and versions are checked by their own tests; here only the numbers in words
    const words = plainText(text).replace(/\b[A-Z0-9]{4}…[A-Z0-9]{4}\b/g, '').replace(/\b[0-9a-f]{40,64}\b/g, '').replace(/\bC[A-Z2-7]{55}\b/g, '').replace(/\bG[A-Z2-7]{55}\b/g, '').replace(/…/g, ' ').replace(/\bv?\d+\.\d+\.\d+\b/g, '').replace(/\b[a-z]+-?[a-z]*\d+[a-z0-9]*\b/gi, '');
    for (const m of words.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const n = (m[0] as string).replace(/,$/, '');
      if (!allowed.has(n) && !allowed.has(n.replace(/,/g, ''))) unknown.add(`${p.slug}: ${n}`);
    }
  }
  assert.deepEqual([...unknown], [], 'a number on a developer page that is not read from the sources');
});

test('the pages hold words, not markup: no dash, no style attribute, headings in order, links that go somewhere', () => {
  const routes = new Set(['/', '/wallet', '/check', '/rescue', '/live', '/passkey-check', ...pages.map((p) => p.path)]);
  for (const p of dev) {
    const all = strings(p).join('\n');
    assert.ok(!/[\u2013\u2014]/.test(all) && !/\sstyle=/.test(all), `${p.slug}: a dash or a style attribute`);
    assert.ok(!/\bS[A-Z2-7]{55}\b/.test(all), `${p.slug}: a secret-shaped string`);
    assert.equal(p.heading.text, `${p.heading.before}${p.heading.mark}${p.heading.after}`);
    for (const t of strings(p).flatMap((x) => parseInline(x))) {
      if (t.kind !== 'link') continue;
      if (/^https:\/\//.test(t.href)) continue;
      const [path = ''] = t.href.split('#');
      assert.ok(routes.has(path), `${p.slug}: ${t.href} is a page of the site`);
    }
  }
});

test('the search finds the developer pages by what is on them', () => {
  const index = searchIndex(pages);
  for (const p of dev) {
    assert.ok(index.some((e) => e.path === p.path), `${p.path} is indexed`);
    for (const s of p.sections) assert.ok(index.some((e) => e.path === `${p.path}#${s.id}`), `${p.path}#${s.id} is indexed`);
  }
});
