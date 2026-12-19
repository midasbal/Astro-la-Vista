// A conservative map of what the Railway service can reach, by name. Not a test itself (no ".test" in the file name): `service-path.test.ts` uses it, and
// so can a one-off report. The service runs scripts/serve.ts, which starts the bot (packages/sender) and, as a child process, scripts/keeper.ts and
// scripts/ttl-keeper.ts. From those files every name they mention is followed to the top-level declarations of that name in packages/chain, packages/wallet,
// packages/sender and scripts/lib, and from those declarations to the names they mention, and so on. Names are matched, not types, so a name that two
// declarations share reaches both: the map can say "reachable" for something that is not, never the other way round.
// Source files are read as text (comments removed): top-level declarations start at the left margin.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..');

export const ENTRY_FILES = ['scripts/serve.ts', 'scripts/keeper.ts', 'scripts/ttl-keeper.ts'];
const SOURCE_DIRS = ['packages/chain/src', 'packages/wallet/src', 'packages/sender/src', 'scripts/lib'];

export interface Declaration {
  name: string;
  file: string;
  names: Set<string>;
}

const tsFiles = (dir: string): string[] => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`).sort();

/** The source without block comments and without line comments (a `//` that follows a space or starts a line). */
export const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

const WORD = /[A-Za-z_$][\w$]*/g;
const wordsOf = (text: string): Set<string> => new Set(text.match(WORD) ?? []);

const read = (file: string): string => withoutComments(readFileSync(join(ROOT, file), 'utf8'));

/** The top-level declarations of a file (functions, constants, classes, types), each with every name its body mentions. */
export function declarationsOf(file: string): Declaration[] {
  const out: Declaration[] = [];
  let name: string | undefined;
  let body: string[] = [];
  const flush = (): void => {
    if (name !== undefined) out.push({ name, file, names: wordsOf(body.join('\n')) });
    name = undefined;
    body = [];
  };
  for (const line of read(file).split('\n')) {
    const start = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|abstract class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (start) {
      flush();
      name = start[1] as string;
    }
    body.push(line);
  }
  flush();
  return out;
}

/** The files the entry scripts reach through relative imports (their own helpers), however deep, and every file of the bot. */
export function seedFiles(): string[] {
  const seen = new Set<string>();
  const queue = [...ENTRY_FILES];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of read(file).matchAll(/from\s+'(\.[^']*)'/g)) queue.push(relative(ROOT, resolve(ROOT, dirname(file), m[1] as string)));
  }
  for (const file of tsFiles('packages/sender/src')) seen.add(file);
  return [...seen].sort();
}

export interface ServicePath {
  seeds: string[];
  /** Declarations in packages/chain and packages/wallet that the service can reach, with the file they are in. */
  reached: { name: string; file: string }[];
  /** Every name the service files or any reached declaration mention. */
  names: Set<string>;
}

export function servicePath(): ServicePath {
  const seeds = seedFiles();
  const names = new Set<string>();
  for (const file of seeds) for (const w of wordsOf(read(file))) names.add(w);
  const universe = SOURCE_DIRS.flatMap(tsFiles).filter((f) => !seeds.includes(f)).flatMap(declarationsOf);
  const byName = new Map<string, Declaration[]>();
  for (const d of universe) byName.set(d.name, [...(byName.get(d.name) ?? []), d]);
  const reached = new Map<string, Declaration>();
  const queue = [...names];
  const queued = new Set(queue);
  while (queue.length > 0) {
    const name = queue.shift() as string;
    for (const d of byName.get(name) ?? []) {
      const key = `${d.file}#${d.name}`;
      if (reached.has(key)) continue;
      reached.set(key, d);
      for (const next of d.names) {
        names.add(next);
        if (!queued.has(next)) {
          queued.add(next);
          queue.push(next);
        }
      }
    }
  }
  const list = [...reached.values()].filter((d) => /^packages\/(chain|wallet)\//.test(d.file)).map((d) => ({ name: d.name, file: d.file }));
  return { seeds, reached: list.sort((a, b) => (a.file + a.name).localeCompare(b.file + b.name)), names };
}
