// The exit bot as a service: this is what the container runs (Dockerfile: CMD node scripts/serve.ts). It is two loops in one process:
//   1. the bot (packages/sender): reads the alarms of every armed wallet at every ledger and exits the ones in alarm; it also
//      observes one reserve of the practice pool every few minutes, which is its on-chain proof of life (scripts/check-live.ts reads it)
//   2. the keeper (scripts/keeper.ts) as a child process once an hour: TTL, restore and observe, paid by its own friendbot-funded key
// It makes and funds its own paying accounts on first start. It listens on no port. Everything it writes is a line of the fixed log
// vocabulary (packages/sender/src/log.ts). A SIGTERM or Ctrl-C stops both loops: the child is stopped, sends under way get a few
// seconds, and the journal is append-only, so a stop at any moment leaves it consistent.
//
// Usage: node scripts/serve.ts [--check] [--help]
//   --check   reads the settings, the stacks and the keys (making the keys if they are missing), prints the public keys and exits 0.
//             It makes no network request. This is the dry start the Dockerfile is validated with.
// Settings (environment, all optional; see packages/sender/src/config.ts): STELLAR_RPC_URL, FRIENDBOT_URL, BOT_STATE_DIR (default ./state),
// BOT_SECRETS_DIR (default <state>/keys), BOT_SOURCES (default 16), BOT_MAX_WALLETS, BOT_HOUR_XLM, BOT_DAY_XLM, BOT_WALLET_PER_HOUR,
// BOT_FLOOR_XLM, BOT_PRIORITY_WALLETS, BOT_EXTRA_WALLETS, BOT_CONCURRENCY, BOT_LIVENESS_SEC, BOT_KEEPER_EVERY_SEC, BOT_KEEPER_FIRST_SEC,
// BOT_KEEPER_TIMEOUT_SEC, BOT_KEEPER_RETRY_SEC, KEEPER_STATE_DIR (default <state>/keeper). Secrets in the environment (all optional, each one only switches a
// loop on): COVER2_SECRET (the stuck-queue guard), PRACTICE_TRADER_SECRET (the practice price follower).
// Exit codes: 0 after a clean stop or --check or --help; 1 when it could not start or an unexpected error stopped it.
import { accessSync, constants, lchownSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLLOWER_LIMITS } from '@astro/chain';
import { coverGuardFor, followerFor, loadConfig, loadOrCreateKeys, loadStacks, makeLogger, reasonOf, runChild, runEvery, runOnSchedule, servable, startService } from '@astro/sender';
import type { ChildResult, Logger, SenderConfig } from '@astro/sender';
import { describeSummary, parseSummary } from './lib/keeper-summary.ts';
import { ensureKey } from './lib/keys.ts';
import { repoRoot } from './lib/paths.ts';

export const HELP = `Usage: node scripts/serve.ts [--check] [--help]

Runs the exit bot and, once an hour, the keeper. Listens on no port.
  --check   read the settings, stacks and keys (making missing keys), print the public keys, make no network request, exit 0
Settings are environment variables; see the top of scripts/serve.ts.
`;

const inside = (parent: string, child: string): boolean => {
  const from = relative(parent, child);
  return from === '' || !(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from));
};

/** The directories must be outside the repository (keys must never be inside it), apart from each other, and writable. */
export function checkDirs(config: SenderConfig): void {
  const state = resolve(config.stateDir);
  const secrets = resolve(config.secretsDir);
  const keeper = resolve(config.keeper.stateDir);
  for (const [name, dir] of [['BOT_STATE_DIR', state], ['BOT_SECRETS_DIR', secrets], ['KEEPER_STATE_DIR', keeper]] as const) {
    if (inside(repoRoot, dir)) throw new Error(`${name} points inside the repository. Use a directory outside it (a volume).`);
  }
  if (inside(secrets, state) || inside(secrets, keeper)) throw new Error('The state directories must not be inside the secrets directory. Keep the two apart.');
  for (const dir of [state, secrets, keeper]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      throw new Error(`${dir} is not writable by this user. On a hosting service, check the volume's permissions for the container's user.`);
    }
  }
}

export interface Privileges {
  getuid: () => number;
  setuid: (id: number) => void;
  setgid: (id: number) => void;
  setgroups: (ids: number[]) => void;
  lchown: (path: string, uid: number, gid: number) => void;
  list: (dir: string) => string[];
  isDir: (path: string) => boolean;
}

const realPrivileges = (): Privileges => ({
  getuid: () => process.getuid?.() ?? -1,
  setuid: (id) => process.setuid?.(id),
  setgid: (id) => process.setgid?.(id),
  setgroups: (ids) => process.setgroups?.(ids),
  lchown: lchownSync,
  list: (dir) => readdirSync(dir),
  isDir: (path) => lstatSync(path).isDirectory(),
});

/**
 * Hosting services mount a volume owned by root. If the process starts as root and BOT_RUN_UID names an ordinary user, the data
 * directories are handed to that user and the process becomes that user before anything else (keys, files and the keeper child are then
 * all that user's). Started as an ordinary user, or without BOT_RUN_UID, nothing changes. Returns the user id the process runs as.
 */
export function dropPrivileges(dirs: readonly string[], env: NodeJS.ProcessEnv = process.env, os: Privileges = realPrivileges()): number {
  const text = env.BOT_RUN_UID;
  const current = os.getuid();
  if (text === undefined || text === '' || current !== 0) return current;
  if (!/^[1-9]\d{0,8}$/.test(text)) throw new Error('BOT_RUN_UID must be the number of an ordinary user (not 0).');
  const id = Number(text);
  const hand = (path: string): void => {
    os.lchown(path, id, id);
    if (os.isDir(path)) for (const name of os.list(path)) hand(join(path, name));
  };
  for (const dir of dirs) hand(dir);
  // no group of root's stays with the process
  os.setgroups([]);
  os.setgid(id);
  os.setuid(id);
  if (os.getuid() !== id) throw new Error(`The process could not become user ${id}; refusing to run.`);
  return id;
}

/**
 * One service per state directory: a second process on the same journal would send on its own, and the journal's protection only works
 * across restarts. The lock file holds the process id; a lock of a process that is gone (or is this very process, as when a container
 * restarts with the same id) is taken over. Returns a function that gives the lock up.
 */
export function acquireLock(path: string, pid: number = process.pid, alive: (other: number) => boolean = isAlive): () => void {
  let held: number | undefined;
  try {
    held = Number(readFileSync(path, 'utf8').trim());
  } catch {
    held = undefined;
  }
  if (held !== undefined && Number.isInteger(held) && held > 0 && held !== pid && alive(held)) {
    throw new Error(`Another service (process ${held}) is already using ${path.replace(/\/[^/]*$/, '')}. Two must never share one state directory.`);
  }
  writeFileSync(path, `${pid}\n`, { mode: 0o600 });
  return () => {
    try {
      if (Number(readFileSync(path, 'utf8').trim()) === pid) rmSync(path);
    } catch {
      // already gone
    }
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The stuck-queue loop looks at the chain this often (about 5 ledgers short of a minute), the first time shortly after the start. */
export const COVER_EVERY_MS = 55_000;
export const COVER_FIRST_MS = 20_000;

/** What is kept of the keeper's words: its last line of the fixed summary shape, and its last five lines to show after a failure. */
export const KEEPER_CAPTURE = { match: /^summary reserves=/, tail: 5 } as const;

/**
 * Writes what a keeper pass leaves in the service log, and nothing else of its words. The summary line is read by its strict shape
 * (numbers only) and written as a sentence of ours; a line that does not fit the shape is ignored. After a non-zero exit or a timeout the
 * last five lines are written too, each through the logger's own scrubber (a secret key shaped text is replaced, a line is cut).
 */
export function logKeeperPass(logger: Logger, result: ChildResult): boolean {
  const failed = result.timedOut || result.code !== 0;
  logger.log('keeper', { reason: result.timedOut ? 'pass stopped: too long' : `pass ended with exit code ${result.code ?? result.signal ?? 'none'}`, ms: result.ms, count: result.lines });
  const summary = result.matched === undefined ? undefined : parseSummary(result.matched);
  if (summary !== undefined) logger.log('keeper', { reason: `summary: ${describeSummary(summary)}` });
  else if (!failed) logger.log('keeper', { reason: 'summary: the pass printed no summary line' });
  if (failed) for (const line of result.tail ?? []) logger.log('keeper', { reason: `output: ${line}` });
  return failed;
}

/** The environment the keeper child gets: where to find its directories and the network, and nothing else. */
export function keeperEnv(config: SenderConfig, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: resolve(config.keeper.stateDir), SECRETS_DIR: resolve(config.secretsDir), KEEPER_STATE_DIR: resolve(config.keeper.stateDir), STELLAR_RPC_URLS: config.rpcUrls.join(','), FRIENDBOT_URL: config.friendbotUrl };
  for (const name of ['PATH', 'TMPDIR', 'NODE_OPTIONS', 'TZ']) if (base[name] !== undefined) env[name] = base[name];
  // the keeper's second line for the stuck-queue guard signs with the second cover's key, so that one key is passed on (and no other secret)
  if (base['COVER2_SECRET'] !== undefined && base['COVER2_SECRET'] !== '') env['COVER2_SECRET'] = base['COVER2_SECRET'];
  return env;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const unknown = args.filter((arg) => arg !== '--check');
  if (unknown.length > 0) throw new Error(`Unknown option ${unknown[0]}. Try --help.`);
  const logger: Logger = makeLogger();
  const config = loadConfig();
  checkDirs(config);
  // started as root with BOT_RUN_UID set (a hosting volume is root's): hand the data to the ordinary user and become it
  const dirs = [config.stateDir, config.secretsDir, config.keeper.stateDir].map((dir) => resolve(dir));
  const runsAs = dropPrivileges(dirs);
  if (runsAs === 0) logger.log('error', { reason: 'running as root: set BOT_RUN_UID to an ordinary user number so that the service gives up root at the start' });

  if (args.includes('--check')) {
    const app = loadStacks(config.stacksFile);
    const stacks = servable(app.stacks);
    if (stacks.length === 0) throw new Error('The stacks file has no stack with a policy, a pool and an observer.');
    const { keypairs, created } = loadOrCreateKeys(config.secretsDir, config.sources);
    logger.log('keys', { count: keypairs.length, reason: created > 0 ? `${created} new source accounts made` : 'source accounts read from files' });
    for (const keypair of keypairs) logger.log('keys', { source: keypair.publicKey(), reason: 'paying account (public key)' });
    const keeperKey = ensureKey(config.secretsDir, 'fee-payer').keypair;
    logger.log('keys', { source: keeperKey.publicKey(), reason: 'keeper paying account (public key)' });
    logger.log('start', { count: stacks.length, reason: `check passed for ${stacks.map((s) => s.id).join(' and ')}` });
    return;
  }

  const unlock = acquireLock(join(resolve(config.stateDir), 'bot.lock'));
  process.on('exit', unlock);
  const controller = new AbortController();
  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) {
      // a second signal ends it now; what was in the air is in the journal
      process.exit(process.exitCode ?? 0);
    }
    stopping = true;
    logger.log('shutdown', { reason: `${signal}: stopping both loops` });
    controller.abort();
    // a stop that takes too long ends the process; what was in the air is in the journal
    setTimeout(() => process.exit(process.exitCode ?? 0), 40_000).unref();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop(signal));
  for (const event of ['unhandledRejection', 'uncaughtException'] as const) {
    process.on(event, (error: unknown) => {
      logger.log('error', { reason: `${event}: ${reasonOf(error)}` });
      controller.abort();
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 5_000).unref();
    });
  }

  const service = await startService(config, { sink: (line) => console.log(line) });
  // the keeper's own paying account, made now so that its public key is in the log with the others (the keeper funds it on its first pass)
  const keeperKey = ensureKey(config.secretsDir, 'fee-payer').keypair;
  logger.log('keys', { source: keeperKey.publicKey(), reason: 'keeper paying account (public key)' });

  const keeperScript = fileURLToPath(new URL('./keeper.ts', import.meta.url));
  // anchored schedule (packages/chain/src/keeper-timing.ts): a pass starts every period after the last START, and a failed pass is tried again
  // after the retry pause instead of waiting out the whole period
  const keeper = runOnSchedule(
    async () => {
      logger.log('keeper', { reason: 'pass starting' });
      const result = await runChild(process.execPath, [keeperScript], { env: keeperEnv(config), cwd: repoRoot, timeoutMs: config.keeper.timeoutSec * 1000, signal: controller.signal, capture: KEEPER_CAPTURE });
      const failed = logKeeperPass(logger, result);
      if (failed && !controller.signal.aborted) logger.log('keeper', { reason: `the pass failed, another one starts in ${Math.round(config.keeper.retrySec / 60)} minutes` });
      return { failed };
    },
    { firstMs: config.keeper.firstSec * 1000, everyMs: config.keeper.everySec * 1000, retryMs: config.keeper.retrySec * 1000, signal: controller.signal, onError: (error) => logger.log('error', { reason: `keeper: ${reasonOf(error)}` }) },
  );
  // the stuck-queue guard: a queue of the second cover is put back by this service after COVER_LIMITS.maxStanding ledgers. Without
  // COVER2_SECRET it says so once and goes on without the loop (the keeper's pass is then the only guard, and check-live says when that fails).
  const guard = coverGuardFor(
    loadStacks(config.stacksFile) as never,
    service.chain,
    process.env,
    (reason, extra) => logger.log('cover', { reason, ...extra }),
    (reason) => logger.log('cover', { reason }),
  );
  const cover = guard === undefined ? Promise.resolve() : runEvery(async () => void (await guard.tick()), { firstMs: COVER_FIRST_MS, everyMs: COVER_EVERY_MS, signal: controller.signal, onError: (error) => logger.log('error', { reason: `cover: ${reasonOf(error)}` }) });
  // the practice price follower: the practice market follows the real XLM price in small steps. Without PRACTICE_TRADER_SECRET it says so once and
  // goes on without the loop.
  const follower = followerFor(
    loadStacks(config.stacksFile) as never,
    service.chain,
    process.env,
    (reason, extra) => logger.log('practice', { reason, ...extra }),
    (reason) => logger.log('practice', { reason }),
  );
  const following = follower === undefined ? Promise.resolve() : runEvery(async () => void (await follower.tick()), { firstMs: FOLLOWER_LIMITS.firstMs, everyMs: FOLLOWER_LIMITS.everyMs, signal: controller.signal, onError: (error) => logger.log('error', { reason: `practice follower: ${reasonOf(error)}` }) });
  await Promise.all([service.run(controller.signal), keeper, cover, following]);
}

if (import.meta.main) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      // the one line a failed start prints: the first line of the reason, with anything shaped like a secret key removed
      const reason = reasonOf(error).replace(/S[A-Z2-7]{55}/g, '[removed]').slice(0, 300);
      console.log(JSON.stringify({ t: new Date().toISOString(), event: 'error', reason: `could not start: ${reason}` }));
      process.exit(1);
    },
  );
}
