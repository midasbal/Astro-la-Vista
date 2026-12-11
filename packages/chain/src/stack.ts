// The two stacks the product runs on, and the one rule that keeps them apart: every read and every flow takes one stack's
// configuration, and an address that belongs to the other stack is refused instead of being used by mistake.
import type { Chain } from './chain.ts';
import { UserError } from './errors.ts';
import type { ReadContext } from './readers.ts';

export interface StackConfig {
  id: 'stack1' | 'stack2';
  label: string;
  /** The Stack 2 run new wallets on the site use, the default (absent for Stack 1). `pool` is that run's pool. */
  run?: number;
  pool?: string;
  /** Stack 2 only: every run that has a pool, with whether the bot and the keeper serve it. The default run is always served. */
  runs?: StackRunConfig[];
  backstop: string;
  policy?: string;
  observer?: string;
  helper?: string;
  /** The price adapter (Stack 2 has its own; Stack 1's practice pool has the one recorded for it). */
  adapter?: string;
  /** Stack 1 only: our practice price market (the practice controls of the site move and restore its price). */
  practiceMarket?: string;
  /** Stack 2 only: the backstop's comet pool and the two practice markets. */
  comet?: string;
  markets?: { collateral: string; stable: string };
  /** Token symbol to contract address. */
  assets: Record<string, string>;
  reserves: { asset: string; index: number }[];
}

/** One Stack 2 run: its pool and reserves, and whether the exit bot and the keeper serve it. */
export interface StackRunConfig {
  run: number;
  pool: string;
  reserves: { asset: string; index: number }[];
  served: boolean;
}

/** The two stacks' names as the pages show them. Fixed text: the stack's own label in the config is a description, not a name. */
export const STACK_LABELS: Readonly<Record<StackConfig['id'], string>> = {
  stack1: "Stack 1: Blend's testnet instance",
  stack2: 'Stack 2: our own Blend instance, practice tokens',
};

/** The part of the generated app config the library reads. */
export interface StacksConfig {
  network: { name: string; passphrase: string; rpc: string };
  stacks: StackConfig[];
}

/** The stack with this id. Unknown ids are an error, never a default. */
export function selectStack(stacks: readonly StackConfig[], id: string): StackConfig {
  const found = stacks.find((stack) => stack.id === id);
  if (!found) throw new UserError(`There is no stack called ${id}.`);
  return found;
}

/** The served runs of a stack (empty for a stack without runs), the default run first. */
export function servedRuns(stack: StackConfig): StackRunConfig[] {
  const served = (stack.runs ?? []).filter((r) => r.served);
  return [...served.filter((r) => r.run === stack.run), ...served.filter((r) => r.run !== stack.run)];
}

/** The pool addresses a stack serves: its served runs, or its one pool when it has no runs. */
export function servedPools(stack: StackConfig): string[] {
  const runs = servedRuns(stack);
  return runs.length > 0 ? runs.map((r) => r.pool) : stack.pool !== undefined ? [stack.pool] : [];
}

/** The run (served or not) whose pool this is, if the stack knows it. */
export const runOfPool = (stack: StackConfig, pool: string): number | undefined => stack.runs?.find((r) => r.pool === pool)?.run;

/** The same stack seen through one of its served pools: `pool`, `run` and `reserves` are that run's. Undefined when the pool is not served. */
export function stackForPool(stack: StackConfig, pool: string): StackConfig | undefined {
  if (pool === stack.pool) return stack;
  const found = servedRuns(stack).find((r) => r.pool === pool);
  return found === undefined ? undefined : { ...stack, run: found.run, pool: found.pool, reserves: found.reserves };
}

/** Every address a stack names, once. The batch helper and the shared quote token appear in both stacks on purpose. */
export function addressesOf(stack: StackConfig): string[] {
  return [...new Set([stack.pool, ...servedRuns(stack).map((r) => r.pool), stack.backstop, stack.policy, stack.observer, stack.helper, stack.adapter, stack.practiceMarket, stack.comet, stack.markets?.collateral, stack.markets?.stable, ...Object.values(stack.assets), ...stack.reserves.map((r) => r.asset)].filter((a): a is string => a !== undefined))];
}

/** Which stacks name this address. */
export const stacksNaming = (stacks: readonly StackConfig[], address: string): string[] => stacks.filter((stack) => addressesOf(stack).includes(address)).map((stack) => stack.id);

/** Throws unless `stack` names `address`: an allow-list for contracts (pool, helper, policy, asset). Wallets are not contracts of a stack and are not checked. */
export function assertOwn(stack: StackConfig, address: string, what: string): string {
  if (!addressesOf(stack).includes(address)) throw new UserError(`${what} ${address} is not part of ${stack.id}.`);
  return address;
}

/** Throws when `address` is named by another stack and not by this one: a pool or policy of Stack 2 used with Stack 1, or the reverse. Unknown addresses (a wallet) pass. */
export function requireOwn(stacks: readonly StackConfig[], stack: StackConfig, address: string, what: string): string {
  const naming = stacksNaming(stacks, address);
  if (naming.length > 0 && !naming.includes(stack.id)) throw new UserError(`${what} ${address} belongs to ${naming.join(' and ')}, not to ${stack.id}.`);
  return address;
}

/** The read context of one stack: its policy, backstop and viewer account. A stack that is not fully set up cannot be read. */
export function readContextFor(chain: Chain, stack: StackConfig, viewer: string): ReadContext {
  if (stack.policy === undefined) throw new UserError(`${stack.id} has no exit policy recorded.`);
  return { chain, viewer, policy: stack.policy, backstop: stack.backstop, ...(stack.adapter !== undefined ? { adapter: stack.adapter } : {}), own: new Set(addressesOf(stack)) };
}

/** The asset contract of a symbol on this stack. */
export function assetOf(stack: StackConfig, symbol: string): string {
  const found = stack.assets[symbol];
  if (found === undefined) throw new UserError(`${stack.id} has no asset ${symbol}.`);
  return found;
}
