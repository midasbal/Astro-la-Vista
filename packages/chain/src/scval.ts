import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

/** Values for contract arguments. */
export const addr = (id: string): xdr.ScVal => new Address(id).toScVal();
export const i128 = (value: bigint | number): xdr.ScVal => nativeToScVal(BigInt(value), { type: 'i128' });
export const u32 = (value: number): xdr.ScVal => xdr.ScVal.scvU32(value);
export const u64 = (value: bigint | number): xdr.ScVal => nativeToScVal(BigInt(value), { type: 'u64' });
export const sym = (value: string): xdr.ScVal => xdr.ScVal.scvSymbol(value);
export const vec = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);
export const bool = (value: boolean): xdr.ScVal => xdr.ScVal.scvBool(value);
/** A struct: a map with symbol keys, sorted by name as the host requires. */
export const struct = (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((name) => new xdr.ScMapEntry({ key: sym(name), val: fields[name] as xdr.ScVal })),
  );
