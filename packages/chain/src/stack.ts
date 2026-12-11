// The two stacks the product runs on, and the one rule that keeps them apart: every read and every flow takes one stack's
// configuration, and an address that belongs to the other stack is refused instead of being used by mistake.
import type { Chain } from './chain.ts';
import { UserError } from './errors.ts';
import type { ReadContext } from './readers.ts';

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

/** Every address a stack names, once. The batch helper and the shared quote token appear in both stacks on purpose. */
export function addressesOf(stack: StackConfig): string[] {
  return [...new Set([stack.pool, stack.backstop, stack.policy, stack.observer, stack.helper, stack.adapter, stack.practiceMarket, stack.comet, stack.markets?.collateral, stack.markets?.stable, ...Object.values(stack.assets), ...stack.reserves.map((r) => r.asset)].filter((a): a is string => a !== undefined))];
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
