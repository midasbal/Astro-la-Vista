import { Operation, contract, xdr } from '@stellar/stellar-sdk';
import type { Keypair } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { addr, i128, struct, u32, vec } from './chain.ts';

/** Blend's request types. The product supplies with 0 and exits with 1, never the collateral types. */
export const REQUEST = { supply: 0, withdraw: 1 } as const;

export const request = (type: number, asset: string, amount: bigint | number): xdr.ScVal =>
  struct({ address: addr(asset), amount: i128(amount), request_type: u32(type) });

/** Arguments of `submit` for a wallet acting for itself. */
export const submitArgs = (wallet: string, requests: xdr.ScVal[]): xdr.ScVal[] => [addr(wallet), addr(wallet), addr(wallet), vec(requests)];

export interface Positions {
  supply: Map<number, bigint>;
  collateral: Map<number, bigint>;
  liabilities: Map<number, bigint>;
}

export async function positions(chain: Chain, viewer: string, pool: string, who: string): Promise<Positions> {
  const raw = await chain.view<Record<'supply' | 'collateral' | 'liabilities', Map<number, bigint> | Record<string, bigint>>>(viewer, pool, 'get_positions', [addr(who)]);
  const toMap = (value: Map<number, bigint> | Record<string, bigint>): Map<number, bigint> =>
    value instanceof Map ? value : new Map(Object.entries(value).map(([key, amount]) => [Number(key), amount]));
  return { supply: toMap(raw.supply), collateral: toMap(raw.collateral), liabilities: toMap(raw.liabilities) };
}

export interface Cover {
  queuedPct: bigint;
  tokens: bigint;
  shares: bigint;
}

export async function cover(chain: Chain, viewer: string, backstop: string, pool: string): Promise<Cover> {
  const data = await chain.view<{ q4w_pct: bigint; tokens: bigint; shares: bigint }>(viewer, backstop, 'pool_data', [addr(pool)]);
  return { queuedPct: data.q4w_pct, tokens: data.tokens, shares: data.shares };
}

export async function backstopShares(chain: Chain, viewer: string, backstop: string, pool: string, who: string): Promise<bigint> {
  const balance = await chain.view<{ shares: bigint }>(viewer, backstop, 'user_balance', [addr(pool), addr(who)]);
  return balance.shares;
}

export async function tokenBalance(chain: Chain, viewer: string, token: string, who: string): Promise<bigint> {
  return chain.view<bigint>(viewer, token, 'balance', [addr(who)]);
}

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
