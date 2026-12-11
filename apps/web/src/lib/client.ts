// What the wallet page needs, built from the generated public configuration: a chain connection and the stack the page reads.
import { Chain, DEPLOYER_ADDRESS, TESTNET_PASSPHRASE, readContextFor, selectStack, testnetNetwork } from '@astro/chain';
import { appConfig } from './config.ts';

/** Throws unless the generated configuration is for the network this code is written for. */
export function makeChain(): Chain {
  if (appConfig.network.passphrase !== TESTNET_PASSPHRASE) throw new Error('This build is not configured for the test network.');
  return new Chain(testnetNetwork(appConfig.network.rpc));
}

export const stack1 = () => selectStack(appConfig.stacks as never, 'stack1');

/** The account every read is made as: the public deployer (reads need an account address, not its funds). */
export const VIEWER = DEPLOYER_ADDRESS;

export const readContext = (chain: Chain) => readContextFor(chain, stack1(), VIEWER);

export const explorerUrl = (address: string): string => `https://stellar.expert/explorer/testnet/contract/${address}`;
export const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
