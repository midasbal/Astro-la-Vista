// The keeper's last line, and the reading of it. The keeper prints one line of a fixed shape, made of numbers only, at the very end of a
// pass. The service that runs the keeper as a child process reads that line and writes a sentence of its own from the numbers into its log;
// nothing else the keeper prints (free text: addresses, error messages) reaches the service log except through the secret scrubber on a
// failure (see serve.ts). Keeping the shape strict is what makes that safe: a line that does not match is ignored.

export interface Tally {
  /** Reserves of the served pools looked at, and how many of them are fresh now (observed in this pass or within the minimum gap). */
  reserves: number;
  fresh: number;
  /** Observations sent in this pass. */
  sent: number;
  /** Entries kept alive, the fewest days left among them after the pass, and how many were extended. */
  entries: number;
  shortestDays: number;
  extended: number;
  /** Fees charged for the observations and extensions of this pass, in stroops (restores are not counted). */
  feeStroops: number;
  /** Things that made the pass exit non-zero. */
  failures: number;
}

export const newTally = (): Tally => ({ reserves: 0, fresh: 0, sent: 0, entries: 0, shortestDays: 0, extended: 0, feeStroops: 0, failures: 0 });

/** `summary reserves=14/14 sent=14 entries=161 shortest_days=44.0 extended=0 fee_stroops=102300 failures=0` */
export function summaryLine(t: Tally): string {
  const whole = (n: number): number => (Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
  const days = Number.isFinite(t.shortestDays) && t.shortestDays >= 0 ? t.shortestDays : 0;
  return `summary reserves=${whole(t.fresh)}/${whole(t.reserves)} sent=${whole(t.sent)} entries=${whole(t.entries)} shortest_days=${days.toFixed(1)} extended=${whole(t.extended)} fee_stroops=${whole(t.feeStroops)} failures=${whole(t.failures)}`;
}

const SHAPE = /^summary reserves=(\d{1,6})\/(\d{1,6}) sent=(\d{1,6}) entries=(\d{1,7}) shortest_days=(\d{1,5}\.\d) extended=(\d{1,7}) fee_stroops=(\d{1,12}) failures=(\d{1,6})$/;

/** The numbers of a summary line, or undefined when the line is anything else. */
export function parseSummary(line: string): Tally | undefined {
  const m = SHAPE.exec(line.trim());
  if (m === null) return undefined;
  const n = (i: number): number => Number(m[i]);
  return { fresh: n(1), reserves: n(2), sent: n(3), entries: n(4), shortestDays: n(5), extended: n(6), feeStroops: n(7), failures: n(8) };
}

/** The sentence the service logs for a summary: words of ours and numbers, nothing else. */
export function describeSummary(t: Tally): string {
  const lumens = (t.feeStroops / 1e7).toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return `${t.fresh} of ${t.reserves} reserves fresh, ${t.sent} observed in this pass, ${t.entries} entries kept alive (fewest days left ${t.shortestDays.toFixed(1)}, ${t.extended} extended), fee ${lumens === '' ? '0' : lumens} lumens, ${t.failures} ${t.failures === 1 ? 'failure' : 'failures'}`;
}
