// The docs' two small pure rules, kept apart from the browser code so the tests can run them: which section is in view, and where the arrow keys go in a list.

/** The section that is "in view": the last one whose top has passed the line `offset` from the top of the window, or the first when none has. Pure, for the test. */
export function pickActive(tops: readonly number[], offset: number): number {
  let active = 0;
  tops.forEach((top, i) => {
    if (top <= offset) active = i;
  });
  return active;
}

/** The next index in a list of `count` when moving by `step` (1 or -1), wrapping round; -1 when the list is empty. Pure, for the test. */
export function moveIndex(current: number, step: number, count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return step > 0 ? 0 : count - 1;
  return (current + step + count) % count;
}
