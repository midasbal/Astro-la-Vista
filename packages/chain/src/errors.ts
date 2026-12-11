/** A failure the person using the code can act on. Scripts print the message as is, without a stack. */
export class UserError extends Error {}

/** A transaction that was accepted, simulated cleanly, and then failed when it ran on the chain. */
export class FailedOnChain extends UserError {
  readonly hash: string;
  constructor(label: string, hash: string) {
    super(`${label} failed on chain (${hash})`);
    this.hash = hash;
  }
}
