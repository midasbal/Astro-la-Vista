// Turns a practice reply into an HTTP response and guards what comes in: JSON only, a small body, nothing cached.
import type { PracticeReply } from './practice';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
const MAX_BODY = 1024;

export async function handle(request: Request, run: (body: unknown) => Promise<PracticeReply>, wantsBody = false): Promise<Response> {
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
