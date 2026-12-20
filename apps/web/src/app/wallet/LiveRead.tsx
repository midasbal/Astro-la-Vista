'use client';

import { Mark } from '../../components/app/kit.tsx';
import { readLine, updatedAgo } from '../../landing/live-read.ts';
import { ActionButtons } from '../../components/app/ActionButtons.tsx';
import { useNow } from './shell.tsx';

interface Props {
  reading: boolean;
  at: number | undefined;
  failure: { count: number; retryAt: number } | undefined;
  paused: boolean;
}

/** The line that says when the state was read, whether the last read failed and that it will try again, with the small "Read now" for anyone who wants it. */
export function ReadFull({ reading, at, failure, paused, onRead, blocked }: Props & { onRead: () => void; blocked?: string | undefined }) {
  const now = useNow(1000);
  const text = readLine({ reading, at, now, paused, ...(failure !== undefined ? { failure } : {}) });
  return (
    <div className="wp-read" data-reading={reading ? 'true' : 'false'} data-failed={failure !== undefined ? 'true' : 'false'}>
      <p className="wp-read-line" role="status" aria-live="polite">
        {reading && <Mark tone="unread" />}
        {text}
      </p>
      <ActionButtons specs={[{ key: 'read-now', label: reading ? 'Reading...' : 'Read now', onClick: onRead, blocked: reading ? 'It is reading now. This is available again when it has finished.' : blocked, working: reading }]} />
    </div>
  );
}

/** The short form for the bar of a phone: "Updated 4 seconds ago", or that the read failed. */
export function ReadAge({ reading, at, failure }: Pick<Props, 'reading' | 'at' | 'failure'>) {
  const now = useNow(1000);
  if (reading) return <>Reading now</>;
  if (failure !== undefined) return <>Read failed, trying again</>;
  if (at === undefined) return <>Not read yet</>;
  return <>Updated {updatedAgo((now - at) / 1000)}</>;
}
