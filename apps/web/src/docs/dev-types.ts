// The shapes of docs/dev-source.ts, which scripts/make-docs-source.ts writes from the repository. Kept apart so that the page code and the script share them.

/** A code excerpt: its file, its first and last line (1-based, inclusive) and its lines with their common indent removed. */
export interface Excerpt {
  readonly id: string;
  readonly file: string;
  readonly from: number;
  readonly to: number;
  readonly lang: 'rust' | 'ts' | 'yaml';
  readonly lines: readonly string[];
}

/** A numeric constant of a source file: its name, the file and line it is on, and its value. */
export interface Constant {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly value: number;
}

/** A Kani harness: the function's name and its line. */
export interface Harness {
  readonly name: string;
  readonly line: number;
}

export interface DeployedContract {
  readonly key: string;
  readonly name: string;
  readonly dir: string;
  readonly wasmHash: string;
  readonly wasmBytes: number;
  readonly deployedAtLedger: number;
  readonly stack1: string;
  readonly stack2?: string;
}

export interface ByHashContract {
  readonly name: string;
  readonly origin: string;
  readonly wasmHash: string;
  readonly stack1?: string | undefined;
  readonly stack2?: string | undefined;
  readonly note?: string;
}

export interface DevSource {
  readonly excerpts: Readonly<Record<string, Excerpt>>;
  readonly constants: Readonly<Record<string, Constant>>;
  readonly proofs: { readonly exitPolicy: readonly Harness[]; readonly observer: readonly Harness[]; readonly exitPolicyFile: string; readonly observerFile: string };
  readonly rustTests: Readonly<Record<'exitPolicy' | 'batchHelper' | 'observer' | 'practiceMarket', { readonly run: number; readonly ignored: number }>>;
  readonly tsTests: { readonly chain: number; readonly wallet: number; readonly sender: number };
  readonly contracts: readonly DeployedContract[];
  readonly byHash: readonly ByHashContract[];
  readonly toolchain: { readonly stellarCli: string; readonly rustc: string; readonly node: string; readonly stellarSdk: string };
  readonly manifestKeys: readonly string[];
  readonly apiRoutes: readonly string[];
  readonly sender: {
    readonly capDefault: number;
    readonly capMax: number;
    readonly hourXlm: number;
    readonly dayXlm: number;
    readonly perWalletPerHour: number;
    readonly floorXlm: number;
    readonly concurrency: number;
    readonly sourcesMax: number;
    readonly onceMaxLedgers: number;
    readonly livenessSec: number;
    readonly friendbotUrl: string;
    readonly envNames: readonly string[];
  };
  readonly live: { readonly livenessLedgers: number; readonly keeperLedgers: number; readonly marketRounds: number; readonly marketPercent: number; readonly graceSeconds: number; readonly minDays: number; readonly keeperPeriodSec: number };
  readonly proveTimeoutSecs: number;
  readonly ceilings: { readonly exit: number; readonly arming: number; readonly observation: number; readonly exitAfterVerdict: number };
}
