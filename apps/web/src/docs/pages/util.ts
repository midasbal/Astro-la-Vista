import type { MarkedHeading } from '../../landing/trust.ts';

/** A heading with one key word on the block (the site's one treatment). */
export const heading = (before: string, mark: string, after: string): MarkedHeading => ({ before, mark, after, text: `${before}${mark}${after}` });

export const num = (n: number): string => n.toLocaleString('en-US');
export const ledgers = (n: number): string => `${num(n)} ${n === 1 ? 'ledger' : 'ledgers'}`;
