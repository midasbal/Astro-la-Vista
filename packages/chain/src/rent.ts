// What storing data costs on the network right now, and how our fee ceilings follow it.
//
// Since protocol 23 the rent a transaction pays depends on how much Soroban state the whole network holds: the price per kilobyte rises
// in a straight line from `rentFee1KbSorobanStateSizeLow` (at no state) to `...High` (at the target size), and above the target it climbs
// `sorobanStateRentFeeGrowthFactor` times as fast. On the public testnet the state grew from 5.09 GB on Dec 11 to 5.91 GB on Dec 17
// (target 7 GB), which raised the price per kilobyte from about 2,600 to about 5,800 stroops, and the cost of supply and arm with it
// (rent is more than 99 percent of that fee; notes/46). Nothing in our contracts changed.
//
// The formula below is the host's own (`compute_rent_write_fee_per_1kb`, soroban-env-host 30), in integers. Isomorphic: no node: imports.
import { xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';

/** The price per kilobyte at which every fee ceiling in `FEE_CEILING` was set (measured on Dec 17 at 5,741; a little above, so the ceilings keep a margin). */
export const REFERENCE_RENT_PER_1KB = 5_800;

/** The network's own floor for the price per kilobyte. */
export const MINIMUM_RENT_PER_1KB = 1_000;

export interface RentSettings {
  /** `rentFee1KbSorobanStateSizeLow`: may be negative. */
  low: bigint;
  /** `rentFee1KbSorobanStateSizeHigh`: the price per kilobyte at the target size. */
  high: bigint;
  /** `sorobanStateTargetSizeBytes`. */
  targetBytes: bigint;
  /** `sorobanStateRentFeeGrowthFactor`: how much faster the price climbs above the target. */
  growth: bigint;
  /** The average of the network's live state size window (what the fee uses), in bytes. */
  stateBytes: bigint;
}

/** The price per kilobyte, in stroops, for a network that holds `stateBytes` of Soroban state. The host's formula, exactly. */
export function rentPer1Kb(stateBytes: bigint, settings: Omit<RentSettings, 'stateBytes'>): number {
  const { low, high, targetBytes, growth } = settings;
  const multiplier = high - low > 0n ? high - low : 0n;
  const target = targetBytes > 0n ? targetBytes : 1n;
  const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
  let fee: bigint;
  if (stateBytes < targetBytes) fee = ceilDiv(multiplier * stateBytes, target) + low;
  else fee = high + ceilDiv(multiplier * (stateBytes - targetBytes) * growth, target);
  const floor = BigInt(MINIMUM_RENT_PER_1KB);
  const result = fee > floor ? fee : floor;
  return result > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(result);
}

export interface RentStatus {
  /** Stroops per kilobyte of rent right now. */
  perKb: number;
  /** The state size as a share of the target, in percent. Above 100 the price climbs steeply. */
  percentOfTarget: number;
  /** How many times the reference price (`REFERENCE_RENT_PER_1KB`) it is, never below 1: the factor the fee ceilings are raised by. */
  scale: number;
  stateBytes: number;
  targetBytes: number;
}

export function rentStatusOf(settings: RentSettings): RentStatus {
  const perKb = rentPer1Kb(settings.stateBytes, settings);
  return {
    perKb,
    percentOfTarget: (Number(settings.stateBytes) * 100) / Math.max(1, Number(settings.targetBytes)),
    scale: Math.max(1, perKb / REFERENCE_RENT_PER_1KB),
    stateBytes: Number(settings.stateBytes),
    targetBytes: Number(settings.targetBytes),
  };
}

/** The two network settings the price comes from, as ledger keys. */
export function rentKeys(): xdr.LedgerKey[] {
  const key = (id: xdr.ConfigSettingId): xdr.LedgerKey => xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: id } as never));
  return [key(xdr.ConfigSettingId.configSettingContractLedgerCostV0), key(xdr.ConfigSettingId.configSettingLiveSorobanStateSizeWindow)];
}

/** Reads the settings out of the two config entries. Throws when they are not what they should be. */
export function rentSettingsFrom(entries: readonly { val: unknown }[]): RentSettings {
  let cost: Record<string, unknown> | undefined;
  let window: unknown[] | undefined;
  for (const entry of entries) {
    const setting = (entry.val as { configSetting?: Record<string, unknown> }).configSetting ?? (entry.val as Record<string, unknown>);
    if (setting.contractLedgerCost !== undefined) cost = setting.contractLedgerCost as Record<string, unknown>;
    if (setting.liveSorobanStateSizeWindow !== undefined) window = setting.liveSorobanStateSizeWindow as unknown[];
  }
  if (cost === undefined || window === undefined || window.length === 0) throw new Error('the network settings for storage rent were not found');
  const big = (value: unknown, name: string): bigint => {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number' || typeof value === 'string') return BigInt(value);
    throw new Error(`the network setting ${name} is not a number`);
  };
  const sum = window.reduce<bigint>((total, item) => total + big(item, 'liveSorobanStateSizeWindow'), 0n);
  return {
    low: big(cost.rentFee1KbSorobanStateSizeLow, 'rentFee1KbSorobanStateSizeLow'),
    high: big(cost.rentFee1KbSorobanStateSizeHigh, 'rentFee1KbSorobanStateSizeHigh'),
    targetBytes: big(cost.sorobanStateTargetSizeBytes, 'sorobanStateTargetSizeBytes'),
    growth: big(cost.sorobanStateRentFeeGrowthFactor, 'sorobanStateRentFeeGrowthFactor'),
    stateBytes: sum / BigInt(window.length),
  };
}

/** Reads the network's storage price now: one request for two config entries. */
export async function readRentStatus(server: Pick<rpc.Server, 'getLedgerEntries'>): Promise<RentStatus> {
  const found = await server.getLedgerEntries(...rentKeys());
  return rentStatusOf(rentSettingsFrom(found.entries));
}

/**
 * The most a fee ceiling is raised to when the storage price is high, in stroops, by the kind of flow (notes/46, notes/47). Above the network's
 * storage target the price climbs 5,000 times as fast: a brand new wallet's supply and arm costs about 3.1 billion stroops at 101 percent of the
 * target, a wallet's first exit about 0.26 billion. A transaction's fee field is an unsigned 32 bit number in the protocol, so no transaction
 * can carry more than 4,294,967,295 stroops (429 lumens): the visitor limit is 4.2 billion, 420 lumens, and arming a new wallet works up to
 * about 101.35 percent of the target. Above that nothing we run could send it, for anyone (a throwaway account holds 10,000 lumens, so the
 * account is not the limit; the protocol is).
 */
export const FEE_HARD_MAX = 4_200_000_000;
/** The largest fee a transaction can carry at all (the protocol's unsigned 32 bit fee field). */
export const PROTOCOL_MAX_FEE = 4_294_967_295;
/** The same for exits (the bot's, a stranger's, a visitor's Exit now), with or without a ticket: 200 lumens, so a wallet's first exit works up to about 107 percent of the target. A rescue is never held to the visitor limit. */
export const RESCUE_HARD_MAX = 2_000_000_000;
/** The same for the service's own practice flows (the jump, the restore, the drip, the cover's pull and put-back, the follower's trades, the keeper's restores): 100 lumens, which holds them up to about 106 percent of the target. */
export const PRACTICE_HARD_MAX = 1_000_000_000;

/** A fixed cap raised with the storage price: never lowered, never above `hardMax`. `scale` 1 or less leaves it as it is. */
export function raisedBy(base: number, scale: number, hardMax: number): number {
  if (!(scale > 1)) return base;
  return Math.max(base, Math.min(Math.ceil(base * scale), hardMax));
}

/** A fixed cap of a flow that has no ceiling of its own, raised with the storage price. A chain that cannot say (a test double) or cannot read it leaves the cap as it is. */
export async function scaledCap(chain: object, base: number, hardMax: number = PRACTICE_HARD_MAX): Promise<number> {
  const scaled = (chain as { scaledFee?: (base: number, hardMax: number) => Promise<number> }).scaledFee;
  if (typeof scaled !== 'function') return base;
  try {
    return await scaled.call(chain, base, hardMax);
  } catch {
    return base;
  }
}

/** The price against the one the ceilings were set at, in words: "about the price the ceilings were set at", or "1.4 times the price ...". */
export function againstReference(perKb: number): string {
  const ratio = perKb / REFERENCE_RENT_PER_1KB;
  if (ratio < 1.05) return 'about the price our limits were set at';
  return `${Math.round(ratio * 10) / 10} times the price our limits were set at`;
}

/** From this share of the storage target the site says the test network's storage is full rather than nearly full. */
export const FULL_PERCENT = 100;

/** The one plain sentence a visitor reads when a flow is refused because of the network's storage price. No numbers: it is the same for everyone on the test network. */
export function rentSentence(status: Pick<RentStatus, 'percentOfTarget'>): string {
  const word = status.percentOfTarget >= FULL_PERCENT ? 'full' : 'nearly full';
  return `The test network's storage is ${word}, so anything that stores data costs far more than usual right now, for everyone on it. Try again later.`;
}

/** The sentence under a fee that is shown above its usual limit because of the storage price. */
export function rentFeeNote(status: Pick<RentStatus, 'percentOfTarget'>): string {
  const word = status.percentOfTarget >= FULL_PERCENT ? 'full' : 'nearly full';
  return `The test network's storage is ${word}, so this fee is higher than usual for everyone on it.`;
}
