// Writes apps/web/src/generated/app-config.json from the deployment manifest: public fields only (contract addresses, asset
// lists, run numbers), chosen one by one below; asset lists are checked entry by entry. It reads the manifest and nothing else: never the secrets directory, never the
// environment file. The output is gitignored and made again by every build and every dev start.
//
// Usage: node scripts/make-app-config.ts [--out path]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UserError } from './lib/log.ts';
import { readManifest, type Manifest } from './lib/manifest.ts';
import { repoRoot } from './lib/paths.ts';

export interface BuildInfo {
  /** The commit the site was built from, or a plain statement that it is unknown. */
  commit: string;
  /** ISO time of the build. */
  builtAt: string;
}

interface Reserve {
  asset: string;
  index: number;
}

export interface StackConfig {
  id: 'stack1' | 'stack2';
  label: string;
  /** The Stack 2 run in use (absent for Stack 1). */
  run?: number;
  pool?: string;
  backstop: string;
  policy?: string;
  observer?: string;
  helper?: string;
  /** Token symbol to contract address. */
  assets: Record<string, string>;
  reserves: Reserve[];
}

export interface AppConfig {
  network: { name: string; passphrase: string; rpc: string };
  build: BuildInfo;
  stacks: StackConfig[];
}

/** Token symbol to contract address, copied entry by entry; anything that is not a contract address stops the build. */
export function contractAssets(source: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [symbol, address] of Object.entries(source)) {
    if (!/^[A-Z0-9]{1,12}$/.test(symbol) || !/^C[A-Z2-7]{55}$/.test(address)) throw new UserError(`asset ${symbol} is not a symbol and a contract address; it was not copied to the app config`);
    out[symbol] = address;
  }
  return out;
}

export const RPC_URL = 'https://soroban-testnet.stellar.org';

/** Picks the public fields. Every field is named here; nothing is copied wholesale. */
export function buildAppConfig(manifest: Manifest, build: BuildInfo): AppConfig {
  const helper = manifest.contracts['batchHelper']?.id;
  const pick = (reserves: { asset: string; index: number }[] | undefined): Reserve[] => (reserves ?? []).map((r) => ({ asset: r.asset, index: r.index }));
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
      assets: contractAssets(practice.assets),
      reserves: pick(practice.pool?.reserves),
    });
  }

  const s2 = manifest.stack2;
  if (s2 !== undefined) {
    const pool = s2.pools?.find((p) => p.run === s2.run);
    stacks.push({
      id: 'stack2',
      label: 'Our own Blend instance with practice tokens',
      run: s2.run,
      ...(pool !== undefined ? { pool: pool.id } : {}),
      backstop: s2.blend.backstop,
      ...(s2.exitPolicy !== undefined ? { policy: s2.exitPolicy.id } : {}),
      ...(s2.observer !== undefined ? { observer: s2.observer.id } : {}),
      ...(helper !== undefined ? { helper } : {}),
      assets: contractAssets(s2.tokens),
      reserves: pick(pool?.reserves),
    });
  }
  return { network: { name: manifest.network, passphrase: manifest.passphrase, rpc: RPC_URL }, build, stacks };
}

export function main(argv: string[]): void {
  const at = argv.indexOf('--out');
  const out = at >= 0 ? argv[at + 1] : join(repoRoot, 'apps', 'web', 'src', 'generated', 'app-config.json');
  if (out === undefined) throw new UserError('--out needs a path');
  const manifest = readManifest();
  if (manifest === undefined) throw new UserError('deployments/testnet.json is missing');
  // Vercel sets this for every build; a local build says so plainly instead of guessing.
  const commit = process.env['VERCEL_GIT_COMMIT_SHA']?.slice(0, 12) ?? 'local build (no commit id)';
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
