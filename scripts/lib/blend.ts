import { Operation, contract } from '@stellar/stellar-sdk';
import type { Keypair } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { addr } from './chain.ts';

// The request builders and the pool reads live in @astro/chain; what is left here is pool set-up, which only scripts do.
export { REQUEST, backstopShares, cover, positions, request, submitArgs, tokenBalance } from '@astro/chain';
export type { Cover, Positions } from '@astro/chain';

export async function specOfContract(chain: Chain, id: string): Promise<contract.Spec> {
  return contract.Spec.fromWasm(await chain.server.getContractWasmByContractId(id));
}

export interface ReserveSettings {
  /** Collateral and liability factors, seven decimals. */
  factor: number;
  /** Highest utilization, seven decimals. Default 95 percent. A reserve is never made to pay out above it. */
  maxUtil?: number;
}

export const reserveMetadata = ({ factor, maxUtil = 9_500_000 }: ReserveSettings): Record<string, unknown> => ({
  index: 0,
  decimals: 7,
  c_factor: factor,
  l_factor: factor,
  util: 7_500_000,
  max_util: maxUtil,
  r_base: 100_000,
  r_one: 500_000,
  r_two: 5_000_000,
  r_three: 15_000_000,
  reactivity: 200,
  supply_cap: 10n ** 18n,
  enabled: true,
});

/** Adds a reserve to a pool that is still being set up: queue it, then set it. */
export async function addReserve(chain: Chain, admin: Keypair, pool: string, poolSpec: contract.Spec, asset: string, settings: ReserveSettings): Promise<void> {
  const metadata = reserveMetadata(settings);
  await chain.send(
    admin,
    Operation.invokeContractFunction({ contract: pool, function: 'queue_set_reserve', args: poolSpec.funcArgsToScVals('queue_set_reserve', { asset, metadata }) }),
    { quiet: true },
  );
  await chain.invoke(admin, pool, 'set_reserve', [addr(asset)], { quiet: true });
}

export interface ReserveRecord {
  asset: string;
  index: number;
  cFactor: number;
  lFactor: number;
}

export async function readReserves(chain: Chain, viewer: string, pool: string): Promise<ReserveRecord[]> {
  const list = await chain.view<string[]>(viewer, pool, 'get_reserve_list');
  const reserves: ReserveRecord[] = [];
  for (const asset of list) {
    const reserve = await chain.view<{ config: { index: number; c_factor: number; l_factor: number } }>(viewer, pool, 'get_reserve', [addr(asset)]);
    reserves.push({ asset, index: reserve.config.index, cFactor: reserve.config.c_factor, lFactor: reserve.config.l_factor });
  }
  return reserves;
}
