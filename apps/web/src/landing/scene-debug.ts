// The debug readout of the landing scene: what to show, as plain text. It is rendered only when the page is opened with ?scene=debug (see page.tsx),
// and it stays in the code until the landing page is finished (notes/61 says how to remove it). Pure: dissolve.ts fills a Snapshot, this file words it.

export interface LineReport {
  readonly text: string;
  readonly chars: number;
  readonly expected: number;
  readonly actual: number;
  readonly delta: number;
  readonly ok: boolean;
  readonly why: string;
}

export interface Snapshot {
  readonly state: 'waiting' | 'on' | 'off';
  /** why it is off (or what it is waiting for), in words */
  readonly reason: string;
  readonly attempts: number;
  readonly builds: number;
  readonly lastBuildMs: number | undefined;
  readonly motionReduce: boolean;
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly visualWidth: number | undefined;
  readonly visualHeight: number | undefined;
  readonly visualScale: number | undefined;
  readonly dpr: number;
  readonly ratio: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly stageTop: number;
  readonly sceneWidth: number;
  readonly sceneHeight: number;
  readonly scrollY: number;
  readonly p: number;
  readonly drawn: number;
  readonly phase: string;
  readonly visible: boolean;
  readonly sticky: string;
  readonly squares: number;
  readonly frames: number;
  readonly lastFrameMs: number | undefined;
  readonly scrollEvents: number;
  readonly ticks: number;
  readonly face: string;
  readonly faceLoaded: boolean;
  readonly heroBottom: number | undefined;
  readonly revealBottom: number | undefined;
  readonly layout: string;
  readonly lines: readonly LineReport[];
  readonly errors: number;
  readonly lastError: string;
}

const num = (v: number | undefined, digits = 1): string => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(digits));
const size = (w: number | undefined, h: number | undefined): string => `${num(w, 0)} by ${num(h, 0)}`;
const yes = (v: boolean): string => (v ? 'yes' : 'no');

/** The whole readout as text, one fact to a line. */
export function formatDebug(s: Snapshot): string {
  const head = s.state === 'on' ? 'EFFECT: ON' : s.state === 'waiting' ? `EFFECT: WAITING (${s.reason})` : `EFFECT: OFF (${s.reason})`;
  const rows = [
    'scene debug (?scene=debug)',
    head,
    `layout attribute: ${s.layout}  phase: ${s.phase === '' ? '-' : s.phase}`,
    `reduced motion: ${yes(s.motionReduce)}`,
    `window: ${size(s.innerWidth, s.innerHeight)} (needs at least ${s.minWidth} by ${s.minHeight})`,
    `visual viewport: ${size(s.visualWidth, s.visualHeight)} scale ${num(s.visualScale, 2)}`,
    `pixel ratio: device ${num(s.dpr, 2)}, used ${num(s.ratio, 2)}; canvas ${size(s.canvasWidth, s.canvasHeight)}`,
    `stage: ${size(s.stageWidth, s.stageHeight)} top ${num(s.stageTop)}  scene: ${size(s.sceneWidth, s.sceneHeight)}`,
    `scroll y: ${num(s.scrollY, 0)}  pinned distance: ${num(s.sceneHeight - s.stageHeight, 0)}`,
    `progress p: ${num(s.p, 3)}  drawn: ${num(s.drawn, 3)}  scene on screen: ${yes(s.visible)}`,
    `sticky: ${s.sticky}`,
    `squares: ${s.squares}  frames drawn: ${s.frames}  last frame: ${num(s.lastFrameMs, 2)} ms`,
    `scroll events: ${s.scrollEvents}  ticks: ${s.ticks}`,
    `tries: ${s.attempts}  builds: ${s.builds}  last build: ${num(s.lastBuildMs, 0)} ms`,
    `hero ends at ${num(s.heroBottom, 0)}, second section at ${num(s.revealBottom, 0)}, stage ${num(s.stageHeight, 0)}`,
    `display face: ${s.face === '' ? '-' : s.face} loaded: ${yes(s.faceLoaded)}`,
  ];
  if (s.lines.length === 0) rows.push('font check: not run yet');
  for (const l of s.lines) {
    rows.push(`font check "${l.text}": ${l.chars} letters, width ${num(l.actual)} vs ${num(l.expected)} (${l.delta >= 0 ? '+' : ''}${num(l.delta * 100)}%) ${l.ok ? 'ok' : `FAILS: ${l.why}`}`);
  }
  rows.push(`errors: ${s.errors}${s.lastError === '' ? '' : `, last: ${s.lastError}`}`);
  return rows.join('\n');
}
