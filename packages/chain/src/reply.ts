// What the page shows for an answer of the site's own routes. Usually the answer is our JSON, with a plain sentence in `what`. But the
// hosting firewall (a rate limit, a method rule, Attack Mode) can answer first with its own page, which is HTML or text, with a 403 or a
// 429: that must never reach a person as a raw error or a parse failure. Every other answer that is not ours is turned into a sentence too.

/** The shape of every practice answer, as the page reads it. */
export interface Said {
  ok: boolean;
  what: string;
  hash?: string;
  limit?: string;
  pending?: boolean;
  freeInLedgers?: number;
}

const blocked = (what: string): Said => ({ ok: false, what, limit: 'blocked' });

/** The answer of one of our routes, from the HTTP status, the content type and the body text. Never throws. */
export function practiceAnswer(status: number, contentType: string | null, text: string): Said {
  if ((contentType ?? '').toLowerCase().includes('json')) {
    try {
      const body = JSON.parse(text) as unknown;
      if (typeof body === 'object' && body !== null && typeof (body as { what?: unknown }).what === 'string' && typeof (body as { ok?: unknown }).ok === 'boolean') return body as Said;
    } catch {
      // not JSON after all: handled like any other answer that is not ours
    }
  }
  if (status === 429) return blocked('Too many presses from your network. Wait a minute and try again. Nothing was sent.');
  if (status === 403) return blocked("The site's protection turned this request away, most likely because of too many presses from your network. Wait a minute and try again. Nothing was sent.");
  if (status >= 500) return { ok: false, what: 'The site did not answer properly just now (it may be busy). Nothing was changed. Try again in a minute.', limit: 'server' };
  return { ok: false, what: 'The site gave an answer this page could not read. Nothing was changed. Try again in a minute.', limit: 'server' };
}
