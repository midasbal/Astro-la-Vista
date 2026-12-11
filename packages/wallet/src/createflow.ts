// The steps of creating a wallet, as a small state machine so the page cannot show "not finished" while a creation is still going on.
// A passkey that was made and then lost a later step is `stranded`, and only then: a creation in progress is `working`.

export type CreateState<S> =
  | { step: 'idle' }
  | { step: 'working'; signer?: S }
  | { step: 'stranded'; signer: S; message: string }
  | { step: 'done' };

export type CreateEvent<S> =
  | { type: 'begin' }
  | { type: 'passkey'; signer: S }
  /** Try the slow steps again for the passkey that already exists (no new passkey). */
  | { type: 'retry' }
  | { type: 'finished' }
  | { type: 'failed'; message: string };

export const createStart: CreateState<never> = { step: 'idle' };

export function createFlow<S>(state: CreateState<S>, event: CreateEvent<S>): CreateState<S> {
  switch (event.type) {
    case 'begin':
      return state.step === 'working' ? state : { step: 'working' };
    case 'passkey':
      return state.step === 'working' ? { step: 'working', signer: event.signer } : state;
    case 'retry':
      return state.step === 'stranded' ? { step: 'working', signer: state.signer } : state;
    case 'finished':
      return state.step === 'working' ? { step: 'done' } : state;
    case 'failed':
      // a failure before the passkey exists leaves nothing behind; one after it leaves a passkey with no wallet
      if (state.step !== 'working') return state;
      return state.signer === undefined ? { step: 'idle' } : { step: 'stranded', signer: state.signer as S, message: event.message };
  }
}
