'use client';

import { useEffect, useState } from 'react';
import type { HealthReport } from '@astro/chain';
import { healthLook } from '../landing/live.ts';

/** A few plain lines about our own services, read from the chain by /api/health. A failed read says "unknown", never "healthy". */
export function HealthPanel() {
  const [report, setReport] = useState<HealthReport | 'failed' | undefined>();
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch('/api/health', { cache: 'no-store' })
        .then((response) => (response.ok ? (response.json() as Promise<HealthReport>) : Promise.reject(new Error('bad answer'))))
        .then((body) => live && setReport(body))
        .catch(() => live && setReport('failed'));
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const STATE = { ok: 'quiet', warn: 'alarm', bad: 'alarm', unknown: 'unread' } as const;
  const word = { ok: 'fine', warn: 'worth a look', bad: 'NOT fine', unknown: 'unknown' } as const;
  return (
    <section>
      <h2>Health</h2>
      {report === undefined && <p>Reading the chain.</p>}
      {report === 'failed' && <p>Health: unknown (the health check could not be reached).</p>}
      {report !== undefined && report !== 'failed' && (
        <ul>
          {report.ledger !== undefined && <li>Read at ledger {report.ledger}</li>}
          {report.items.map((item) => {
            // the bot's line says only what the record shows (a recorded look, written by the bot, the keeper or a visitor), not that the bot runs
            const shown = item.name === 'bot' ? healthLook(item) : { text: item.text, word: word[item.status] };
            return (
              <li key={item.name} data-state={STATE[item.status]}>
                {shown.text} ({shown.word})
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
