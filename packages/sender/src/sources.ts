// The accounts that send the bot's transactions. A source can have one transaction in flight at a time (the network takes one pending
// contract transaction per account), so a source is leased for one send and given back. A source below its floor is not used.
import type { TxSource } from '@astro/chain';

export interface Lease {
  readonly source: TxSource;
  /** Gives the source back. Calling it twice is harmless. */
  release(): void;
}

export class SourcePool {
  private readonly sources: TxSource[];
  private readonly busy = new Set<string>();
  private readonly low = new Set<string>();
  readonly floorXlm: number;

  constructor(sources: TxSource[], floorXlm = 100) {
    const keys = sources.map((source) => source.publicKey());
    if (new Set(keys).size !== keys.length) throw new Error('Two sources are the same account.');
    this.sources = sources;
    this.floorXlm = floorXlm;
  }

  get size(): number {
    return this.sources.length;
  }

  /** How many sources could be leased right now. */
  get free(): number {
    return this.sources.filter((source) => !this.busy.has(source.publicKey()) && !this.low.has(source.publicKey())).length;
  }

  /** How many sources are usable at all (not under the floor). */
  get usable(): number {
    return this.sources.filter((source) => !this.low.has(source.publicKey())).length;
  }

  /** Records a source's balance in lumens. Under the floor it is set aside; at or above it, it is used again. */
  setBalance(publicKey: string, xlm: number): void {
    if (xlm < this.floorXlm) this.low.add(publicKey);
    else this.low.delete(publicKey);
  }

  /** The next free source, or undefined when every one is busy or under the floor. Never waits. */
  lease(): Lease | undefined {
    const source = this.sources.find((candidate) => !this.busy.has(candidate.publicKey()) && !this.low.has(candidate.publicKey()));
    if (source === undefined) return undefined;
    const key = source.publicKey();
    this.busy.add(key);
    let released = false;
    return {
      source,
      release: () => {
        if (released) return;
        released = true;
        this.busy.delete(key);
      },
    };
  }
}
