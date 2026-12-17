// The chain pipeline lives in @astro/chain. This file keeps the scripts' imports and their defaults: the scripts' own network
// record (with the secrets directory) and a logger that prints.
import { Chain as BaseChain } from '@astro/chain';
import type { Network } from './config.ts';

export {
  FEE_CEILING,
  SimulationError,
  addr,
  bool,
  codeKey,
  contractErrors,
  feeChargedOf,
  i128,
  instanceKey,
  persistentKey,
  resourcesOf,
  sleep,
  struct,
  sym,
  u32,
  u64,
  vec,
} from '@astro/chain';
export type { Resources, SendOptions, TxResult } from '@astro/chain';

export class Chain extends BaseChain {
  declare readonly network: Network;

  constructor(network: Network) {
    super(network, { log: (message) => console.log(message) });
  }
}
