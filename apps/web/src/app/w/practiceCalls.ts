import { practiceAnswer } from '@astro/chain';
import type { Said } from '@astro/chain';

/** One call to a practice route of the site. The answer is always a sentence for a person, even when the hosting firewall answered instead of us. */
export async function post(path: string, body?: unknown): Promise<Said> {
  try {
    const response = await fetch(path, { method: 'POST', cache: 'no-store', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    // the answer may be the hosting firewall's own page (a 403 or 429, HTML): never shown raw, never a parse failure
    return practiceAnswer(response.status, response.headers.get('content-type'), await response.text());
  } catch {
    return { ok: false, what: 'The site could not be reached. Nothing was changed. Try again.', limit: 'network' };
  }
}
