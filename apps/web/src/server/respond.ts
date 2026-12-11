// Turns a practice reply into an HTTP response and guards what comes in: a request budget first (no network read, no body read), then
// JSON only and a small body, nothing cached. The budget lives in the memory of one running instance; see packages/chain/src/guard.ts.
import { Limiter, clientOf } from '@astro/chain';
import type { PracticeReply } from './practice';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
const MAX_BODY = 1024;
const limiter = new Limiter(Date.now());

export async function handle(request: Request, run: (body: unknown) => Promise<PracticeReply>, wantsBody = false): Promise<Response> {
  const taken = limiter.take(clientOf(request.headers), Date.now());
  if (!taken.ok) {
    return json(429, { ok: false, what: `Too many requests just now. Try again in ${taken.retryAfter} ${taken.retryAfter === 1 ? 'second' : 'seconds'}. Nothing was sent.`, limit: 'rate' }, { 'Retry-After': String(taken.retryAfter) });
  }
  let body: unknown;
  if (wantsBody) {
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return json(415, { ok: false, what: 'Send the request as JSON.', limit: 'input' });
    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, { ok: false, what: 'The request is too large.', limit: 'input' });
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return json(400, { ok: false, what: 'The request is not valid JSON.', limit: 'input' });
    }
  }
  let result: PracticeReply;
  try {
    result = await run(body);
  } catch {
    // never put an error's text into the answer: it could name a place or a key
    result = { status: 500, body: { ok: false, what: 'Something went wrong on the server. Nothing was sent that is not shown above. Try again later.', limit: 'server' } };
  }
  const extra: Record<string, string> = result.status === 503 ? { 'Retry-After': '5' } : {};
  return json(result.status, result.body, extra);
}

const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
