// The sections of the wallet page: five steps in order (your wallet, test money, a pool, protection, an alarm), then Manage and Recent. Which step is done, which is now, which is next;
// which one is open (one at a time); and when the page moves by itself. Pure: scripts/test/wallet-sections.test.ts pins it.

export const STEP_IDS = ['wallet', 'fund', 'pool', 'protect', 'try'] as const;
export type StepId = (typeof STEP_IDS)[number];
export type SectionId = StepId | 'manage' | 'recent';
export type StepState = 'done' | 'now' | 'next';

/** The words of each step: the title of its section and the short name in the rail. The step number is its place in this list, the one counter of the page. */
export const STEP_WORDS: Readonly<Record<StepId, { title: string; short: string }>> = {
  wallet: { title: 'Make or sign in to your wallet', short: 'Your wallet' },
  fund: { title: 'Add test money', short: 'Test money' },
  pool: { title: 'Choose a pool', short: 'A pool' },
  protect: { title: 'Turn on protection', short: 'Protection' },
  try: { title: 'Try an alarm', short: 'An alarm' },
};
export const stepNumber = (id: StepId): number => STEP_IDS.indexOf(id) + 1;
export const STEP_COUNT = STEP_IDS.length;

/** What the page knows, as plain facts. */
export interface Progress {
  signedIn: boolean;
  /** The wallet and the chosen pool have been read at least once. */
  read: boolean;
  /** The wallet holds no lumens and nothing else that the pool takes. */
  empty: boolean;
  /** The wallet holds something the chosen pool takes. */
  holds: boolean;
  /** The visitor pressed "Use this pool" (or the wallet is already armed or has a position here). */
  chosen: boolean;
  armed: boolean;
  hasSupplied: boolean;
}

export interface StepModel {
  states: Record<StepId, StepState>;
  /** The step the visitor is on: the first one not done. */
  current: StepId;
}

/**
 * Done, now and next for the five steps. A step is done when what it asks for is true now, in the order of the list: so a step goes back to "now" if its fact stops being true
 * (the money is withdrawn, the rule is removed). Until the first read, the page keeps the step it had (`previous`), or says Add test money.
 */
export function stepModel(p: Progress, previous?: StepId): StepModel {
  const done: Record<StepId, boolean> = { wallet: false, fund: false, pool: false, protect: false, try: false };
  done.wallet = p.signedIn;
  if (p.signedIn && !p.read) {
    const keep = previous ?? 'fund';
    const upTo = STEP_IDS.indexOf(keep);
    for (const id of STEP_IDS) done[id] = STEP_IDS.indexOf(id) < upTo;
  } else if (p.signedIn) {
    const positioned = p.armed || p.hasSupplied;
    done.fund = !p.empty || p.holds || positioned;
    done.pool = done.fund && (p.holds || positioned) && (p.chosen || positioned);
    done.protect = done.pool && p.armed && p.hasSupplied;
  }
  // "try" is the last step: it is never done, it is where a protected wallet stays
  let current: StepId = 'try';
  for (const id of STEP_IDS) {
    if (id !== 'try' && !done[id]) {
      current = id;
      break;
    }
  }
  const states = {} as Record<StepId, StepState>;
  for (const id of STEP_IDS) states[id] = id === current ? 'now' : STEP_IDS.indexOf(id) < STEP_IDS.indexOf(current) ? 'done' : 'next';
  return { states, current };
}

export const tagOf = (state: StepState): string => (state === 'done' ? 'Done' : state === 'now' ? 'Now' : 'Next');

// ---- which section is open: one at a time

export interface OpenState {
  /** The open section, none when all are shut. */
  open: SectionId | undefined;
  /** The step the page is on (the model's current). */
  current: StepId;
}

export type OpenEvent = { type: 'current'; id: StepId } | { type: 'toggle'; id: SectionId } | { type: 'open'; id: SectionId };

/**
 * One section is open at most. The step that is now opens by itself when the page moves on to it, but only for a visitor who is following along (the section open is the one that was
 * now): someone who opened Manage, or went back to a finished step, is not moved. A press on an open section shuts it.
 */
export function openReducer(state: OpenState, event: OpenEvent): OpenState {
  switch (event.type) {
    case 'current': {
      if (event.id === state.current) return state;
      const following = state.open === state.current || state.open === undefined;
      return { current: event.id, open: following ? event.id : state.open };
    }
    case 'toggle':
      return { ...state, open: state.open === event.id ? undefined : event.id };
    case 'open':
      return { ...state, open: event.id };
  }
}

/** Whether the page should scroll to a section head that just opened: when its top is under the header, or low in the window. */
export function scrollNeeded(top: number, viewport: number, offset: number): boolean {
  return top < offset || top > viewport * 0.5;
}
