// Writes apps/web/src/generated/app-config.json from the deployment manifest: public fields only (contract addresses, asset
// lists, run numbers), chosen one by one below; asset lists are checked entry by entry. It reads the manifest and nothing else: never the secrets directory, never the
// environment file. The output is gitignored and made again by every build and every dev start.
//
// Usage: node scripts/make-app-config.ts [--out path]
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { UserError } from './lib/log.ts';
import { StrKey } from '@stellar/stellar-sdk';
import { DEFAULT_RPC_URLS } from '@astro/chain';
import type { StackConfig } from '@astro/chain';
import { readManifest, servedRunsIn, type Manifest } from './lib/manifest.ts';
import { repoRoot } from './lib/paths.ts';

export interface BuildInfo {
  /** The commit the site was built from, or a plain statement that it is unknown. */
  commit: string;
  /** ISO time of the build. */
  builtAt: string;
}

export type { StackConfig };

export interface AppConfig {
  network: { name: string; passphrase: string; rpc: string; rpcs: string[] };
  build: BuildInfo;
  stacks: StackConfig[];
  /** The two practice accounts the site's server signs with: public keys only, so the page can read their state from the chain. */
  practiceControls?: { jumper: string; dispenser: string; cover2?: string; trader?: string };
  /** The bot's paying accounts (public keys), for the replay check on the site. Absent when the deployment record lists none. */
  botSources?: string[];
  /** One armed wallet of ours per stack, whose policy reading the live page's board uses for the independent feed's price (public contract addresses). */
  checkWallets?: { stack: 'stack1' | 'stack2'; run?: number; wallet: string; rule: number }[];
  /** Our own probe wallet (a public contract address): the board says whose wallet an exit was. It is never armed. */
  probeWallet?: string;
}

/** Token symbol to contract address, copied entry by entry; anything that is not a contract address stops the build. */
const CONTRACT = /^C[A-Z2-7]{55}$/;

/** Throws unless every address is a contract address: a malformed field stops the build instead of reaching the page. */
export function contractAddresses(source: Record<string, string>): Record<string, string> {
  for (const [name, address] of Object.entries(source)) if (!CONTRACT.test(address)) throw new UserError(`${name} is not a contract address; it was not copied to the app config`);
  return source;
}

export function contractAssets(source: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [symbol, address] of Object.entries(source)) {
    if (!/^[A-Z0-9]{1,12}$/.test(symbol) || !/^C[A-Z2-7]{55}$/.test(address)) throw new UserError(`asset ${symbol} is not a symbol and a contract address; it was not copied to the app config`);
    out[symbol] = address;
  }
  return out;
}

export const RPC_URL = DEFAULT_RPC_URLS[0] as string;

const SHA = /^[0-9a-f]{40}$/;

/**
 * The commit a checkout is at, read from the files of `.git` (HEAD, the branch's ref, packed refs); no git program is run. Undefined when
 * there is no `.git`, or it is not readable as a commit. A `.git` file that points elsewhere (a worktree) is followed.
 */
export function commitFromGit(root: string): string | undefined {
  try {
    let gitDir = join(root, '.git');
    if (!existsSync(gitDir)) return undefined;
    if (statSync(gitDir).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))?.[1]?.trim();
      if (pointer === undefined) return undefined;
      gitDir = isAbsolute(pointer) ? pointer : resolve(root, pointer);
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (SHA.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1]?.trim();
    if (ref === undefined || ref.includes('..')) return undefined;
    const loose = join(gitDir, ref);
    if (existsSync(loose)) {
      const value = readFileSync(loose, 'utf8').trim();
      if (SHA.test(value)) return value;
    }
    const packed = join(gitDir, 'packed-refs');
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, 'utf8').split('\n')) {
        const [sha, name] = line.trim().split(' ');
        if (name === ref && sha !== undefined && SHA.test(sha)) return sha;
      }
    }
  } catch {
    // an unreadable .git says nothing; the next source is tried
  }
  return undefined;
}

/** The commit shown on the site, first of: the checkout's own, Vercel's variable, Railway's variable, a plain statement. */
export function pickCommit(root: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value !== undefined && /^[0-9a-f]{7,40}$/i.test(value) ? value : undefined;
  };
  const found = commitFromGit(root) ?? fromEnv('VERCEL_GIT_COMMIT_SHA') ?? fromEnv('RAILWAY_GIT_COMMIT_SHA');
  return found !== undefined ? found.slice(0, 12) : 'local build (no commit id)';
}

/** Picks the public fields. Every field is named here; nothing is copied wholesale. */
export function buildAppConfig(manifest: Manifest, build: BuildInfo): AppConfig {
  const helper = manifest.contracts['batchHelper']?.id;
  const pick = (reserves: { asset: string; index: number }[] | undefined): StackConfig['reserves'] => (reserves ?? []).map((r) => ({ asset: r.asset, index: r.index }));
  const stacks: StackConfig[] = [];

  const practice = manifest.practice;
  if (practice !== undefined && manifest.blend !== undefined) {
    stacks.push({
      id: 'stack1',
      label: "Blend's testnet instance with the practice pool",
      ...(practice.pool !== undefined ? { pool: practice.pool.id } : {}),
      backstop: manifest.blend.backstop,
      ...(manifest.contracts['exitPolicy'] !== undefined ? { policy: manifest.contracts['exitPolicy'].id } : {}),
      ...(manifest.contracts['observer'] !== undefined ? { observer: manifest.contracts['observer'].id } : {}),
      ...(helper !== undefined ? { helper } : {}),
      ...(practice.adapter !== undefined ? { adapter: practice.adapter.id } : {}),
      ...(manifest.contracts['practiceMarket'] !== undefined ? { practiceMarket: manifest.contracts['practiceMarket'].id } : {}),
      assets: contractAssets(practice.assets),
      reserves: pick(practice.pool?.reserves),
    });
  }

  const s2 = manifest.stack2;
  if (s2 !== undefined) {
    const pool = s2.pools?.find((p) => p.run === s2.run);
    // the served list is checked here too: a default run that is not served, or a served run without a pool, stops the build
    const served = new Set(servedRunsIn(s2));
    stacks.push({
      id: 'stack2',
      label: 'Our own Blend instance with practice tokens',
      run: s2.run,
      ...(pool !== undefined ? { pool: pool.id } : {}),
      backstop: s2.blend.backstop,
      ...(s2.exitPolicy !== undefined ? { policy: s2.exitPolicy.id } : {}),
      ...(s2.observer !== undefined ? { observer: s2.observer.id } : {}),
      ...(helper !== undefined ? { helper } : {}),
      // what Stack 2 needs beyond Stack 1: its own price adapter, the comet behind its backstop and its two practice markets
      ...(s2.adapter !== undefined ? { adapter: s2.adapter.id } : {}),
      comet: s2.blend.comet,
      markets: contractAddresses({ collateral: s2.markets.collateral, stable: s2.markets.stable }) as { collateral: string; stable: string },
      assets: contractAssets(s2.tokens),
      reserves: pick(pool?.reserves),
      runs: (s2.pools ?? []).map((p) => ({ run: p.run, pool: p.id, reserves: pick(p.reserves), served: served.has(p.run) })),
    });
  }
  // every address a stack carries is a contract address, whichever field it is in
  for (const stack of stacks) {
    contractAddresses({ backstop: stack.backstop, ...(stack.pool ? { pool: stack.pool } : {}), ...(stack.policy ? { policy: stack.policy } : {}), ...(stack.observer ? { observer: stack.observer } : {}), ...(stack.helper ? { helper: stack.helper } : {}), ...(stack.adapter ? { adapter: stack.adapter } : {}), ...(stack.practiceMarket ? { practiceMarket: stack.practiceMarket } : {}), ...(stack.comet ? { comet: stack.comet } : {}) });
    contractAddresses(Object.fromEntries(stack.reserves.map((reserve, i) => [`reserve ${i}`, reserve.asset])));
    contractAddresses(Object.fromEntries((stack.runs ?? []).map((r) => [`pool of run ${r.run}`, r.pool])));
  }
  const botSources = manifest.practice?.botSources ?? [];
  for (const key of botSources) if (!StrKey.isValidEd25519PublicKey(key)) throw new UserError('A bot paying account in the deployment record is not a public account key; it was not copied to the app config');
  const checkWallets: NonNullable<AppConfig['checkWallets']> = [];
  const practiceCheck = manifest.practice?.checkWallet;
  if (practiceCheck !== undefined) checkWallets.push({ stack: 'stack1', wallet: practiceCheck.id, rule: practiceCheck.armedRule });
  const stack2Pool = (s2?.pools ?? []).find((p) => p.run === s2?.run && p.checkWallet !== undefined) ?? (s2?.pools ?? []).find((p) => p.checkWallet !== undefined);
  if (stack2Pool?.checkWallet !== undefined) checkWallets.push({ stack: 'stack2', run: stack2Pool.run, wallet: stack2Pool.checkWallet.id, rule: stack2Pool.checkWallet.armedRule });
  const probeWallet = manifest.practice?.probeWallet?.id;
  contractAddresses(Object.fromEntries([...checkWallets.map((c, i) => [`check wallet ${i}`, c.wallet]), ...(probeWallet !== undefined ? [['probe wallet', probeWallet]] : [])]));
  const controls = manifest.practiceControls;
  if (controls !== undefined) {
    for (const [name, key] of Object.entries(controls)) if (!StrKey.isValidEd25519PublicKey(key)) throw new UserError(`The practice account ${name} in the deployment record is not a public account key.`);
    if (manifest.practice?.trader !== undefined && !StrKey.isValidEd25519PublicKey(manifest.practice.trader)) throw new UserError('The practice trader in the deployment record is not a public account key.');
  }
  return { network: { name: manifest.network, passphrase: manifest.passphrase, rpc: RPC_URL, rpcs: [...DEFAULT_RPC_URLS] }, ...(botSources.length > 0 ? { botSources: [...botSources] } : {}), ...(checkWallets.length > 0 ? { checkWallets } : {}), ...(probeWallet !== undefined ? { probeWallet } : {}), ...(controls !== undefined ? { practiceControls: { jumper: controls.jumper, dispenser: controls.dispenser, ...(controls.cover2 !== undefined ? { cover2: controls.cover2 } : {}), ...(manifest.practice?.trader !== undefined ? { trader: manifest.practice.trader } : {}) } } : {}), build, stacks };
}

export function main(argv: string[]): void {
  const at = argv.indexOf('--out');
  const out = at >= 0 ? argv[at + 1] : join(repoRoot, 'apps', 'web', 'src', 'generated', 'app-config.json');
  if (out === undefined) throw new UserError('--out needs a path');
  const manifest = readManifest();
  if (manifest === undefined) throw new UserError('deployments/testnet.json is missing');
  // the checkout's own commit (read from the files of .git, never by running git), then Vercel's variable, then Railway's (a Dockerfile build
  // sees it only through an ARG line), then a plain statement
  const commit = pickCommit(repoRoot);
  const config = buildAppConfig(manifest, { commit, builtAt: new Date().toISOString() });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`wrote ${out} (${config.stacks.length} stacks, commit ${commit})`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof UserError ? error.message : error);
    process.exit(1);
  }
}
