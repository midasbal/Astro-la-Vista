// The notification model: one notice per action, in one of three states (working, done, failed), and a short "Recent" list of what finished. Pure: the component in
// components/app/Notices.tsx holds the state and the clock, and scripts/test/notices.test.ts pins every rule written here.

/** A notice that went through stays at least this long (more if the visitor is hovering or focused on it), so it can always be read. */
export const DONE_MS = 8000;
/** The most notices shown at once: the oldest finished one gives way. */
export const MAX_LIVE = 3;
/** How many finished actions the Recent list keeps. */
export const MAX_RECENT = 12;

export type NoticeState = 'working' | 'done' | 'failed';

/** What an action says about itself, at any moment of its life. */
export interface NoticeInput {
  /** The action (one notice per action: a new step of the same action updates its notice). */
  id: string;
  state: NoticeState;
  /** A short name of the action: "Supply and arm", "Move the price". */
  action: string;
  /** What is happening, what changed, or what went wrong, in plain words. */
  text: string;
  /** While working: which passkey prompt of how many ("Prompt 1 of 2"), only for an action that asks for more than one. */
  prompt?: { n: number; of: number };
  /** While working: what is waited for ("your passkey", "the network"). */
  waiting?: string;
  /** Replaces the state's own word above the text ("Ready to confirm": the action is checked and waits for the visitor). */
  label?: string;
  /** What to do next (failed, and a done notice with a sensible next step). */
  next?: string;
  /** The transaction, once there is one. */
  tx?: string;
  /** The ledger the change was read at, once known. */
  ledger?: number;
}

export interface Notice extends NoticeInput {
  /** Which run of the action this is (a new run of the same action replaces the old notice and gets its own line in Recent). */
  run: number;
  /** Milliseconds left before a done notice goes (only counted down while it is not hovered or focused). */
  left: number;
  /** Hovered or focused: the clock for this notice is held. */
  held: boolean;
  /** True once its leave was asked (by the clock or by the visitor): the component plays the exit, then sends `gone`. */
  leaving: boolean;
}

export interface RecentEntry {
  key: string;
  action: string;
  ok: boolean;
  text: string;
  ledger?: number;
  tx?: string;
  at: number;
}

export interface Notices {
  live: Notice[];
  recent: RecentEntry[];
  runs: number;
}

export const noNotices: Notices = { live: [], recent: [], runs: 0 };

export type NoticeEvent =
  | { type: 'show'; notice: NoticeInput; now: number }
  | { type: 'tick'; ms: number }
  | { type: 'hold'; id: string; held: boolean }
  | { type: 'dismiss'; id: string }
  | { type: 'drop'; id: string }
  | { type: 'gone'; id: string }
  | { type: 'clearRecent' };

const finished = (n: { state: NoticeState }): boolean => n.state !== 'working';

/** The line the Recent list keeps for a notice that finished. */
export const recentOf = (n: Notice, now: number): RecentEntry => ({
  key: `${n.id}#${n.run}`,
  action: n.action,
  ok: n.state === 'done',
  text: n.text,
  ...(n.ledger !== undefined ? { ledger: n.ledger } : {}),
  ...(n.tx !== undefined ? { tx: n.tx } : {}),
  at: now,
});

export function notices(state: Notices, event: NoticeEvent): Notices {
  switch (event.type) {
    case 'show': {
      const input = event.notice;
      const old = state.live.find((n) => n.id === input.id);
      // a notice that was already finished (or on its way out) and is shown again is a new run of the action; a notice still working is updated in place
      const sameRun = old !== undefined && !finished(old) && !old.leaving;
      const run = sameRun ? old.run : state.runs + 1;
      const next: Notice = { ...input, run, left: input.state === 'done' ? DONE_MS : 0, held: sameRun ? old.held : false, leaving: false };
      const others = state.live.filter((n) => n.id !== input.id);
      let live = old === undefined ? [...others, next] : state.live.map((n) => (n.id === input.id ? next : n));
      // too many at once: the oldest finished one gives way (a working one and a failed one are never pushed out)
      while (live.length > MAX_LIVE) {
        const victim = live.find((n) => n.state === 'done' && n.id !== input.id);
        if (victim === undefined) break;
        live = live.filter((n) => n !== victim);
      }
      // what finished goes to Recent once (the same run is not added twice, a later state of it replaces its line)
      let recent = state.recent;
      if (finished(next)) {
        const entry = recentOf(next, event.now);
        recent = [entry, ...recent.filter((r) => r.key !== entry.key)].slice(0, MAX_RECENT);
      }
      return { live, recent, runs: sameRun ? state.runs : state.runs + 1 };
    }
    case 'tick':
      return {
        ...state,
        live: state.live.map((n) => {
          if (n.state !== 'done' || n.held || n.leaving) return n;
          const left = Math.max(0, n.left - event.ms);
          return left === 0 ? { ...n, left, leaving: true } : { ...n, left };
        }),
      };
    case 'hold':
      return { ...state, live: state.live.map((n) => (n.id === event.id ? { ...n, held: event.held } : n)) };
    case 'dismiss':
      // a notice that is still working cannot be dismissed (it would hide what is going on); a finished one can, and an error stays until it is
      return { ...state, live: state.live.map((n) => (n.id === event.id && finished(n) ? { ...n, leaving: true } : n)) };
    case 'drop':
      // the action was taken back (its form changed) before it ran: its working notice leaves without a line in Recent
      return { ...state, live: state.live.map((n) => (n.id === event.id && n.state === 'working' ? { ...n, leaving: true } : n)) };
    case 'gone':
      return { ...state, live: state.live.filter((n) => !(n.id === event.id && n.leaving)) };
    case 'clearRecent':
      return { ...state, recent: [] };
  }
}

/** Whether a notice is read out at once (a failure) or in its turn (everything else). */
export const liveRole = (state: NoticeState): 'alert' | 'status' => (state === 'failed' ? 'alert' : 'status');

/** The small label above a notice's text. */
export const stateWord = (n: Pick<NoticeInput, 'state' | 'prompt' | 'label'>): string => {
  const prompt = n.prompt !== undefined && n.prompt.of > 1 ? `prompt ${n.prompt.n} of ${n.prompt.of}` : undefined;
  if (n.label !== undefined) return prompt === undefined ? n.label : `${n.label}, ${prompt}`;
  if (n.state === 'working') return prompt === undefined ? 'Working' : `Working, ${prompt}`;
  return n.state === 'done' ? 'Done' : 'Did not work';
};

/** The seconds left on a done notice, rounded up (for the thin bar and for tests). */
export const secondsLeft = (n: Pick<Notice, 'left'>): number => Math.ceil(n.left / 1000);

/** The progress of a done notice's clock, 1 (just shown) down to 0 (leaving). */
export const clockFraction = (n: Pick<Notice, 'left'>): number => Math.min(1, Math.max(0, n.left / DONE_MS));

/** How a time is said in the Recent list: "just now", "2 minutes ago", else the clock time. */
export function agoText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 20) return 'just now';
  if (s < 90) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minutes ago`;
  return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
