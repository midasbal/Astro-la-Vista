// Blend's pool, as the product uses it: request builders and the reads that go with them.
import type { xdr } from '@stellar/stellar-sdk';
import type { Chain } from './chain.ts';
import { addr, i128, struct, u32, vec } from './scval.ts';

/** Blend's request types. The product supplies with 0 and exits with 1, never the collateral types. */
export const REQUEST = { supply: 0, withdraw: 1 } as const;

/** Every request type of a Blend v2.1 pool's `submit`. */
export const REQ = { supply: 0, withdraw: 1, supplyCollateral: 2, withdrawCollateral: 3, borrow: 4, repay: 5, fillUserLiquidation: 6, fillBadDebt: 7 } as const;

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
