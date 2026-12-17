// The two-tap rule as a small state machine. Every signing flow is "prepare" (simulate, show the fee) and then "confirm" (the passkey).
// A phone browser only lets a passkey prompt open from a tap, so nothing between the confirm tap and the prompt may wait on the network.
// When the network refuses a call that had simulated cleanly, the flow goes back to preparing with a plain explanation and asks for a
// new confirm tap: the passkey will ask again, and the screen says so.

export interface Summary {
  label: string;
  fee: number;
  cap: number;
  prompts: number;
  /** One plain sentence about the network's storage price, when it is why the fee is high. */
  note?: string;
}

export type TwoTap =
  | { step: 'idle'; signatures: number }
  | { step: 'preparing'; signatures: number; notice?: string }
  | { step: 'ready'; signatures: number; summary: Summary; notice?: string }
  | { step: 'confirming'; signatures: number; summary: Summary }
  | { step: 'done'; signatures: number; hash: string }
  | { step: 'failed'; signatures: number; message: string };

export type TwoTapEvent =
  | { type: 'prepare' }
  | { type: 'prepared'; summary: Summary }
  | { type: 'confirm' }
  | { type: 'confirmed'; hash: string; signatures: number }
  | { type: 'retry'; signatures: number; hash: string }
  | { type: 'failed'; message: string }
  | { type: 'reset' };

export const start: TwoTap = { step: 'idle', signatures: 0 };

export function twoTap(state: TwoTap, event: TwoTapEvent): TwoTap {
  switch (event.type) {
    case 'reset':
      // a call that is being signed cannot be taken back
      return state.step === 'confirming' ? state : start;
    case 'prepare':
      // from idle, done or failed: a fresh start; from ready: preparing again (the numbers went stale)
      if (state.step === 'confirming' || state.step === 'preparing') return state;
      return { step: 'preparing', signatures: state.step === 'ready' ? state.signatures : 0 };
    case 'prepared':
      return state.step === 'preparing' ? { step: 'ready', signatures: state.signatures, summary: event.summary, ...(state.notice !== undefined ? { notice: state.notice } : {}) } : state;
    case 'confirm':
      // only a prepared call can be confirmed, and only once
      return state.step === 'ready' ? { step: 'confirming', signatures: state.signatures, summary: state.summary } : state;
    case 'confirmed':
      return state.step === 'confirming' ? { step: 'done', signatures: state.signatures + event.signatures, hash: event.hash } : state;
    case 'retry':
      return state.step === 'confirming'
        ? {
            step: 'preparing',
            signatures: state.signatures + event.signatures,
            notice: `The network refused this after a clean check (${event.hash.slice(0, 8)}). Nothing changed. It is being checked again; tap confirm once more and the passkey will ask again.`,
          }
        : state;
    case 'failed':
      return state.step === 'confirming' || state.step === 'preparing' || state.step === 'ready' ? { step: 'failed', signatures: state.signatures, message: event.message } : state;
  }
}
