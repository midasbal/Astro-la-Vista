// What the wallet pages need, built from the generated public configuration: a chain connection and the stacks the pages read.
import { ReadChain, DEPLOYER_ADDRESS, TESTNET_PASSPHRASE, readContextFor, selectStack, testnetNetwork } from '@astro/chain';
import type { Chain, StackConfig } from '@astro/chain';
import type { PoolRead } from '@astro/wallet';
import { appConfig } from './config.ts';

/** Throws unless the generated configuration is for the network this code is written for. */
export function makeChain(): ReadChain {
  if (appConfig.network.passphrase !== TESTNET_PASSPHRASE) throw new Error('This build is not configured for the test network.');
  return new ReadChain(testnetNetwork(appConfig.network.rpcs));
}

/** Every stack of this build. */
export const stacks = (): StackConfig[] => appConfig.stacks as unknown as StackConfig[];

export type StackId = StackConfig['id'];

/** The stack with this id; an id this build does not have is an error, never a default. */
export const stackOf = (id: string): StackConfig => selectStack(stacks(), id);

/** The ids of the stacks this build has, Stack 1 first. */
export const stackIds = (): StackId[] => stacks().map((stack) => stack.id);

export const stack1 = () => stackOf('stack1');

/** The account every read is made as: the public deployer (reads need an account address, not its funds). */
export const VIEWER = DEPLOYER_ADDRESS;

export const readContext = (chain: Chain) => readContextFor(chain, stack1(), VIEWER);

/** What the pool flows read from: one stack, with every stack of the build so that an address of the other is refused. */
export const poolRead = (chain: Chain, id: string): PoolRead => ({ chain, stack: stackOf(id), stacks: stacks(), viewer: VIEWER });

export const explorerUrl = (address: string): string => `https://stellar.expert/explorer/testnet/contract/${address}`;
export const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
