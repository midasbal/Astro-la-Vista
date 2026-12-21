// Writes apps/web/src/docs/dev-source.ts: everything the Developer Docs say that comes from the repository itself, read from it and not typed. The code excerpts (each with its file, its
// first and last line number and its lines, copied from the source with their common indent removed), the numeric constants of the contracts, the Kani harnesses with their lines, the
// number of tests in each suite, the contracts of the deployment record with their ids and hashes, the sender's settings, and the thresholds of the live check. The sources are read, never
// changed. scripts/test/docs-developer.test.ts renders this again and fails if the committed copy differs, so run it whenever one of these sources changes.
//
// Usage: node scripts/make-docs-source.ts        (no arguments)
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEE_CEILING, HEALTH_LIMITS, KEEPER_TIMING, KNOWN } from '@astro/chain';
import { DEFAULT_LIMITS, DEFAULT_CAP, HARD_CAP, loadConfig } from '@astro/sender';
import { buildAppConfig } from './make-app-config.ts';
import { SHOWN } from './make-rule-source.ts';
import { readManifest } from './lib/manifest.ts';
import { repoRoot } from './lib/paths.ts';
import type { Constant, DeployedContract, DevSource, Excerpt, Harness } from '../apps/web/src/docs/dev-types.ts';

/** A code excerpt of the docs: found in its file by the text its first line starts with (which must be unique in the file), and ended by a rule. */
export interface ExcerptSpec {
  readonly id: string;
  readonly file: string;
  readonly start: string;
  /** include the doc comment and attributes right above the first line */
  readonly docs?: boolean;
  /** the end: `close` (the first later line that is just the closing brace at the indent of the first line), `lines` (a count), or `through` (the first line containing this text, plus `extra` more lines) */
  readonly end: { readonly kind: 'close' } | { readonly kind: 'lines'; readonly count: number } | { readonly kind: 'through'; readonly text: string; readonly extra?: number };
  readonly lang: 'rust' | 'ts' | 'yaml';
}

const EP = 'contracts/exit-policy/src';
export const EXCERPTS: readonly ExcerptSpec[] = [
  { id: 'decide-tail', file: `${EP}/decision.rs`, start: 'match (facts.alarm)() {', end: { kind: 'close' }, lang: 'rust' },
  { id: 'evaluate', file: `${EP}/alarm.rs`, start: 'pub fn evaluate(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'band', file: `${EP}/alarm.rs`, start: 'pub fn band(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'outside', file: `${EP}/alarm.rs`, start: 'pub fn outside(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'cover-leaving', file: `${EP}/alarm.rs`, start: 'pub fn cover_leaving(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'asset-reason', file: `${EP}/alarm.rs`, start: 'pub fn asset_reason(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'diverges', file: `${EP}/alarm.rs`, start: 'pub fn diverges(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'share-loss', file: `${EP}/alarm.rs`, start: 'pub fn share_loss(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'headed', file: `${EP}/alarm.rs`, start: 'pub fn headed_to_suppliers(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'judge', file: `${EP}/lib.rs`, start: 'fn judge(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'enforce', file: `${EP}/lib.rs`, start: 'pub fn enforce(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'constructor', file: `${EP}/lib.rs`, start: 'pub fn __constructor(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'arming-refused', file: `${EP}/lib.rs`, start: 'let mut readings = Arming {', end: { kind: 'through', text: 'Error::AlarmOn', extra: 1 }, lang: 'rust' },
  { id: 'armed-struct', file: `${EP}/types.rs`, start: 'pub struct Armed {', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'watch-struct', file: `${EP}/types.rs`, start: 'pub struct Watch {', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'supply-and-arm', file: 'contracts/batch-helper/src/lib.rs', start: 'pub fn supply_and_arm(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'no-admin-policy', file: `${EP}/lib.rs`, start: '//! The policy has no administrator', end: { kind: 'lines', count: 1 }, lang: 'rust' },
  { id: 'no-admin-observer', file: 'contracts/observer/src/lib.rs', start: '//! The contract has no administrator', end: { kind: 'lines', count: 1 }, lang: 'rust' },
  { id: 'no-admin-helper', file: 'contracts/batch-helper/src/lib.rs', start: '//! - It holds nothing.', end: { kind: 'lines', count: 2 }, lang: 'rust' },
  { id: 'proof-central', file: `${EP}/proofs.rs`, start: 'let shape_ok = is_a_contract_call', end: { kind: 'close' }, lang: 'rust' },
  { id: 'proof-observer', file: 'contracts/observer/src/proofs.rs', start: 'fn the_loss_test_never_overflows_and_a_rise_never_counts(', docs: true, end: { kind: 'close' }, lang: 'rust' },
  { id: 'urgency', file: 'packages/sender/src/alarms.ts', start: 'export function urgencyOf(', docs: true, end: { kind: 'close' }, lang: 'ts' },
  { id: 'size-exit', file: 'packages/chain/src/exit.ts', start: 'export function sizeExit(', docs: true, end: { kind: 'close' }, lang: 'ts' },
  { id: 'budget-defaults', file: 'packages/sender/src/budget.ts', start: 'export const DEFAULT_LIMITS', end: { kind: 'lines', count: 1 }, lang: 'ts' },
  { id: 'csp', file: 'packages/chain/src/headers.ts', start: 'export function buildCsp(', docs: true, end: { kind: 'close' }, lang: 'ts' },
  { id: 'host-rule', file: 'packages/chain/src/host.ts', start: 'export function isCanonicalHost(', docs: true, end: { kind: 'close' }, lang: 'ts' },
  { id: 'workflow', file: '.github/workflows/live-check.yml', start: 'on:', end: { kind: 'through', text: 'contents: read' }, lang: 'yaml' },
];

/** The landing's own excerpt, "The whole rule": the very lines make-rule-source.ts shows. */
const GATES = { id: 'decision-gates', file: SHOWN.file, from: SHOWN.from, to: SHOWN.to, lang: 'rust' as const };

const read = (root: string, file: string): string => readFileSync(join(root, file), 'utf8');
const indentOf = (line: string): number => /^ */.exec(line)?.[0].length ?? 0;
const DOC_ABOVE = /^\s*(\/\/\/|#\[|\/\*\*|\*|\*\/)/;

/** The lines from `from` to `to` (1-based, inclusive) of a text with the indent they all share removed. */
export function excerptLines(source: string, from: number, to: number): string[] {
  const lines = source.split('\n').slice(from - 1, to);
  const indent = Math.min(...lines.filter((l) => l.trim() !== '').map(indentOf));
  return lines.map((l) => l.slice(indent).trimEnd());
}

export function resolveExcerpt(root: string, spec: ExcerptSpec): Excerpt {
  const all = read(root, spec.file).split('\n');
  const hits = all.map((l, i) => (l.trim().startsWith(spec.start) ? i : -1)).filter((i) => i >= 0);
  if (hits.length !== 1) throw new Error(`${spec.id}: "${spec.start}" is found ${hits.length} times in ${spec.file}, expected exactly once.`);
  const at = hits[0] as number;
  let first = at;
  if (spec.docs === true) while (first > 0 && DOC_ABOVE.test(all[first - 1] as string)) first--;
  let last = at;
  const end = spec.end;
  if (end.kind === 'lines') last = at + end.count - 1;
  else if (end.kind === 'close') {
    const close = ' '.repeat(indentOf(all[at] as string)) + '}';
    last = at;
    while (last < all.length && all[last] !== close) last++;
    if (last >= all.length) throw new Error(`${spec.id}: no closing brace after line ${at + 1} of ${spec.file}.`);
  } else {
    last = at;
    while (last < all.length && !(all[last] as string).includes(end.text)) last++;
    if (last >= all.length) throw new Error(`${spec.id}: "${end.text}" is not found after line ${at + 1} of ${spec.file}.`);
    last += end.extra ?? 0;
  }
  return { id: spec.id, file: spec.file, from: first + 1, to: last + 1, lang: spec.lang, lines: excerptLines(all.join('\n'), first + 1, last + 1) };
}

const CONSTANTS: readonly { name: string; file: string }[] = [
  ...['QUEUE_LIMIT', 'REFERENCE_MAX_AGE_SECS', 'REFERENCE_MAX_SKEW_SECS', 'POOL_PRICE_MAX_AGE_SECS', 'BAD_DEBT_MAX_AGE_LEDGERS', 'RECENT_LOSS_LEDGERS', 'DEBT_MATERIAL_BPS', 'DEFAULT_LINE', 'HEADROOM_TOKENS'].map((name) => ({ name, file: `${EP}/alarm.rs` })),
  ...['MAX_RESERVES', 'MAX_GUARDED', 'MAX_REFERENCES', 'TTL_THRESHOLD_DAYS', 'TTL_EXTEND_DAYS'].map((name) => ({ name, file: `${EP}/lib.rs` })),
  ...['LOSS_TOLERANCE_BPS', 'MAX_OTHER_RESERVES'].map((name) => ({ name, file: 'contracts/observer/src/lib.rs' })),
];

export function constantOf(root: string, name: string, file: string): Constant {
  const lines = read(root, file).split('\n');
  const re = new RegExp(`^(?:pub )?const ${name}: [a-z0-9]+ = (-?[0-9_]+);`);
  const hits = lines.map((l, i) => ({ m: re.exec(l), i })).filter((h) => h.m !== null);
  if (hits.length !== 1) throw new Error(`${name}: found ${hits.length} times in ${file}, expected once.`);
  const hit = hits[0] as { m: RegExpExecArray; i: number };
  return { name, file, line: hit.i + 1, value: Number((hit.m[1] as string).replace(/_/g, '')) };
}

/** The Kani harnesses of a proofs file: the name of each function after a `#[kani::proof]` attribute, with its line. */
export function harnessesOf(source: string): Harness[] {
  const lines = source.split('\n');
  const out: Harness[] = [];
  let found = false;
  lines.forEach((l, i) => {
    if (/^\s*#\[kani::proof\]/.test(l)) found = true;
    else if (found && /^fn /.test(l)) {
      out.push({ name: (/^fn ([a-z0-9_]+)/.exec(l) as RegExpExecArray)[1] as string, line: i + 1 });
      found = false;
    }
  });
  return out;
}

const testsIn = (root: string, files: string[]): { run: number; ignored: number } => {
  let tests = 0;
  let ignored = 0;
  for (const f of files) {
    const text = read(root, f);
    tests += (text.match(/^\s*#\[test\]/gm) ?? []).length;
    ignored += (text.match(/^\s*#\[ignore/gm) ?? []).length;
  }
  return { run: tests - ignored, ignored };
};
const rustFiles = (root: string, dir: string): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...rustFiles(root, `${dir}/${e.name}`));
    else if (e.name.endsWith('.rs')) out.push(`${dir}/${e.name}`);
  }
  return out;
};
const tsTests = (root: string, dir: string): number => {
  let n = 0;
  for (const e of readdirSync(join(root, dir, 'test'))) if (e.endsWith('.test.ts')) n += (read(root, `${dir}/test/${e}`).match(/^\s*(?:test|it)\(/gm) ?? []).length;
  return n;
};

const routesUnder = (root: string, dir: string, prefix: string): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...routesUnder(root, `${dir}/${e.name}`, `${prefix}/${e.name}`));
    else if (e.name === 'route.ts') out.push(prefix);
  }
  return out;
};

export function build(root: string): DevSource {
  const manifest = readManifest(join(root, 'deployments', 'testnet.json'));
  if (manifest === undefined) throw new Error('deployments/testnet.json is missing.');
  const appConfig = buildAppConfig(manifest, { commit: 'unknown', builtAt: '' });
  const stack = (id: string) => appConfig.stacks.find((s) => s.id === id);
  const s1 = stack('stack1');
  const s2 = stack('stack2');
  if (s1 === undefined || s2 === undefined) throw new Error('The deployment record has no Stack 1 or no Stack 2.');
  const excerpts: Record<string, Excerpt> = {};
  for (const spec of EXCERPTS) excerpts[spec.id] = resolveExcerpt(root, spec);
  excerpts[GATES.id] = { id: GATES.id, file: GATES.file, from: GATES.from, to: GATES.to, lang: GATES.lang, lines: excerptLines(read(root, GATES.file), GATES.from, GATES.to) };
  const constants: Record<string, Constant> = {};
  for (const c of CONSTANTS) constants[c.name] = constantOf(root, c.name, c.file);
  const m = manifest.contracts;
  const deployed = (key: 'exitPolicy' | 'observer' | 'batchHelper' | 'practiceMarket', name: string, dir: string, stack1: string | undefined, stack2: string | undefined): DeployedContract => {
    const c = m[key];
    if (c === undefined || stack1 === undefined) throw new Error(`The deployment record has no ${key}.`);
    return { key, name, dir, wasmHash: c.wasmHash, wasmBytes: c.wasmBytes, deployedAtLedger: c.deployedAtLedger, stack1, ...(stack2 !== undefined ? { stack2 } : {}) };
  };
  if (manifest.blend === undefined || manifest.practice?.adapter === undefined) throw new Error('The deployment record has no Blend record or no price adapter.');
  const hashes = manifest.blend.wasmHashes as Record<string, string>;
  const adapterHash = manifest.practice.adapter.wasmHash;
  const tools = (m.exitPolicy as { tools: { stellarCli: string; rustc: string; node: string; stellarSdk: string } }).tools;
  const limits = DEFAULT_LIMITS;
  const config = loadConfig({});
  return {
    excerpts,
    constants,
    proofs: { exitPolicy: harnessesOf(read(root, `${EP}/proofs.rs`)), observer: harnessesOf(read(root, 'contracts/observer/src/proofs.rs')), exitPolicyFile: `${EP}/proofs.rs`, observerFile: 'contracts/observer/src/proofs.rs' },
    rustTests: {
      exitPolicy: testsIn(root, rustFiles(root, EP)),
      batchHelper: testsIn(root, rustFiles(root, 'contracts/batch-helper/src')),
      observer: testsIn(root, rustFiles(root, 'contracts/observer/src')),
      practiceMarket: testsIn(root, rustFiles(root, 'contracts/practice-market/src')),
    },
    tsTests: { chain: tsTests(root, 'packages/chain'), wallet: tsTests(root, 'packages/wallet'), sender: tsTests(root, 'packages/sender') },
    contracts: [
      deployed('exitPolicy', 'Exit rule', 'contracts/exit-policy', s1.policy, s2.policy),
      deployed('observer', 'Observer', 'contracts/observer', s1.observer, s2.observer),
      deployed('batchHelper', 'Batch helper', 'contracts/batch-helper', s1.helper, undefined),
      deployed('practiceMarket', 'Practice market', 'contracts/practice-market', s1.practiceMarket, undefined),
    ],
    byHash: [
      { name: 'Blend factory', origin: 'Blend v2.1', wasmHash: hashes.factory as string, stack1: KNOWN.blendFactory, stack2: manifest.stack2?.blend?.factory },
      { name: 'Blend backstop', origin: 'Blend v2.1', wasmHash: hashes.backstop as string, stack1: KNOWN.blendBackstop, stack2: s2.backstop },
      { name: 'Blend pool', origin: 'Blend v2.1, deployed by our setup scripts', wasmHash: hashes.pool as string, stack1: s1.pool, stack2: s2.pool, note: 'one pool per run on Stack 2' },
      { name: 'Price adapter', origin: "the bytecode of a live mainnet pool's adapter, read only, installed for the practice pools", wasmHash: adapterHash, stack1: s1.adapter, stack2: s2.adapter },
      { name: 'Smart account', origin: 'OpenZeppelin, one per wallet', wasmHash: KNOWN.accountWasmHash, note: 'per wallet' },
      { name: 'Passkey verifier', origin: 'OpenZeppelin', wasmHash: '', stack1: KNOWN.passkeyVerifier, stack2: KNOWN.passkeyVerifier },
    ],
    toolchain: { stellarCli: tools.stellarCli.split(' ')[1] as string, rustc: (tools.rustc.split(' ')[1] as string), node: tools.node, stellarSdk: tools.stellarSdk },
    manifestKeys: Object.keys(manifest),
    apiRoutes: routesUnder(root, 'apps/web/src/app/api', '/api').sort(),
    sender: {
      capDefault: DEFAULT_CAP,
      capMax: HARD_CAP,
      hourXlm: limits.hour / 10_000_000,
      dayXlm: limits.day / 10_000_000,
      perWalletPerHour: limits.perWalletPerHour,
      floorXlm: config.floorXlm,
      concurrency: config.concurrency,
      sourcesMax: 8,
      onceMaxLedgers: Number(/pass < (\d+)/.exec(read(root, 'scripts/open-sender.ts'))?.[1]),
      livenessSec: config.livenessSec,
      friendbotUrl: config.friendbotUrl,
      envNames: [...new Set([...read(root, 'packages/sender/src/config.ts').matchAll(/env\.([A-Z_]+)/g)].map((x) => x[1] as string))].sort(),
    },
    live: {
      livenessLedgers: HEALTH_LIMITS.livenessLedgers,
      keeperLedgers: HEALTH_LIMITS.keeperLedgers,
      marketRounds: HEALTH_LIMITS.marketRounds,
      marketPercent: HEALTH_LIMITS.marketPercent,
      graceSeconds: Number(/graceSeconds: (\d+)/.exec(read(root, 'scripts/check-live.ts'))?.[1]),
      minDays: Number(/minDays: (\d+)/.exec(read(root, 'scripts/check-live.ts'))?.[1]),
      keeperPeriodSec: KEEPER_TIMING.periodSec,
    },
    proveTimeoutSecs: Number(/PROVE_TIMEOUT:-(\d+)/.exec(read(root, 'scripts/prove'))?.[1]),
    ceilings: { exit: FEE_CEILING.exit, arming: FEE_CEILING.arming, observation: FEE_CEILING.observation, exitAfterVerdict: FEE_CEILING.exitAfterVerdict },
  };
}

export function render(root: string): string {
  return [
    '// Written by scripts/make-docs-source.ts from the repository; do not edit by hand. scripts/test/docs-developer.test.ts fails if it differs from what the script makes of the sources.',
    "import type { DevSource } from './dev-types.ts';",
    '',
    `export const DEV = ${JSON.stringify(build(root), null, 2)} as DevSource;`,
    '',
  ].join('\n');
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (process.argv.length > 2) throw new Error('This script takes no arguments.');
  writeFileSync(join(repoRoot, 'apps/web/src/docs/dev-source.ts'), render(repoRoot));
  console.log('wrote apps/web/src/docs/dev-source.ts');
}
