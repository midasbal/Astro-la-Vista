// What the bot does for each alarm. The policy numbers the alarms (0 quiet, 2 cover leaving, 3 no price, 4 price outside the band,
// 6 bad debt, 7 refill); the bot never works an alarm out itself, it only decides how fast to act on the number the policy gave.

export type Urgency = 'quiet' | 'urgent' | 'normal' | 'observe-first';

/**
 * 3 and 4 are the rescue (the window before an attacker can borrow is about 12 ledgers at alarm 3 and about 2 after it), so they go
 * first and with nothing in front of them. 6 may be a stale record after an auction fill, so the reserves are observed and the alarm
 * read again before anything leaves. 2 and 7 are detection (notes/25): the same exit, without hurry. Any other number the policy might
 * give is acted on as normal: the exit call itself is the policy's verdict, so a surprise never makes the bot do less than ask.
 */
export function urgencyOf(alarm: number): Urgency {
  if (!Number.isInteger(alarm) || alarm < 0) throw new RangeError(`An alarm is a whole number from 0, not ${String(alarm)}.`);
  if (alarm === 0) return 'quiet';
  if (alarm === 3 || alarm === 4) return 'urgent';
  if (alarm === 6) return 'observe-first';
  return 'normal';
}
