import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const manifestPath = join(repoRoot, 'deployments', 'testnet.json');
export const wasmPath = (crate: string): string => join(repoRoot, 'target', 'wasm32v1-none', 'release', `${crate}.wasm`);
