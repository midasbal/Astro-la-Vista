// Fetches pages of a running site with plain HTTP requests and checks every security header against the expected values
// (the same text the site serves, from @astro/chain). Works on localhost and on the live host. Sends GET requests to the
// site you name and nothing else.
//
// Usage: node scripts/check-site.ts <url> [--development]
//   --development  expect the policy a `next dev` server serves (eval allowed, no upgrade of insecure requests)
import { cspProblems, nonceOf, STATIC_HEADERS } from '@astro/chain';
import { bundleProblems, clientProblems, hostRuleVerdict } from './check-bundle.ts';

export interface HeaderReport {
  path: string;
  status: number;
  problems: string[];
}

/** Problems with one response's headers; empty when all are as expected. */
export function headerProblems(headers: Headers, development: boolean): string[] {
  const problems: string[] = [];
  for (const { key, value } of STATIC_HEADERS) {
    // a local plain http server must not send HSTS meaningfully, but the value is still ours to set; check it everywhere
    const got = headers.get(key);
    if (got !== value) problems.push(`${key}: expected "${value}", got ${got === null ? 'nothing' : `"${got}"`}`);
  }
  const csp = headers.get('content-security-policy');
  if (csp === null) problems.push('Content-Security-Policy: missing');
  else problems.push(...cspProblems(csp, development).map((p) => `Content-Security-Policy: ${p}`));
  if (headers.get('x-powered-by') !== null) problems.push('X-Powered-By: should not be sent');
  return problems;
}

/** Problems with the markup of one HTML response: every script and stylesheet is ours and carries the request's nonce; no inline style. */
export function markupProblems(body: string, nonce: string, base: string): string[] {
  const problems: string[] = [];
  const origin = new URL(base).origin;
  const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
  for (const [tag] of body.matchAll(/<script\b[^>]*>/gi)) {
    if (attrOf(tag, 'nonce') !== nonce) problems.push(`a script has no nonce, or not this request's nonce: ${tag.slice(0, 80)}`);
    const src = attrOf(tag, 'src');
    if (src !== undefined && new URL(src, base).origin !== origin) problems.push(`a script is loaded from another origin: ${src}`);
  }
  for (const [tag] of body.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attrOf(tag, 'rel') ?? '').toLowerCase();
    const href = attrOf(tag, 'href');
    if (href !== undefined && new URL(href, base).origin !== origin) problems.push(`a link points to another origin: ${href}`);
    if ((rel === 'stylesheet' || rel === 'preload') && attrOf(tag, 'nonce') !== nonce) problems.push(`a ${rel} link has no nonce: ${tag.slice(0, 80)}`);
  }
  if (/<style\b(?![^>]*\bnonce=)/i.test(body)) problems.push('a style element has no nonce');
  if (/<[a-z][^>]*\sstyle\s*=/i.test(body)) problems.push('an inline style attribute (the policy blocks it)');
  return problems;
}

/** The same-origin script files a page loads: script elements and script preloads (the host rule sits in a chunk that may only be preloaded). */
export function scriptUrls(body: string, base: string): string[] {
  const origin = new URL(base).origin;
  const attrOf = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
  const urls = new Set<string>();
  const add = (value: string | undefined): void => {
    if (value === undefined) return;
    const url = new URL(value, base);
    if (url.origin === origin && /\.js$/.test(url.pathname)) urls.add(url.href);
  };
  for (const [tag] of body.matchAll(/<script\b[^>]*>/gi)) add(attrOf(tag, 'src'));
  for (const [tag] of body.matchAll(/<link\b[^>]*>/gi)) if ((attrOf(tag, 'as') ?? '').toLowerCase() === 'script') add(attrOf(tag, 'href'));
  return [...urls].sort();
}

/**
 * Requests, and what each must show: the three pages (the gate twice, to see a fresh nonce), a page that does not exist, and a prefetch
 * request, which once slipped past the proxy. Every one must carry the full set of headers.
 */
const REQUESTS: ReadonlyArray<{ path: string; status: number; headers?: Record<string, string>; json?: true; noindex?: true }> = [
  { path: '/', status: 200 },
  { path: '/gate', status: 200 },
  { path: '/gate', status: 200 },
  { path: '/gate', status: 200, headers: { Purpose: 'prefetch' } },
  { path: '/gate', status: 200, headers: { 'next-router-prefetch': '1' } },
  { path: '/w', status: 200 },
  { path: '/w', status: 200, headers: { Purpose: 'prefetch' } },
  // the replay page: static data from the published record, no chain read
  { path: '/replay', status: 200 },
  // the wallet lookup page the home page links to
  { path: '/s', status: 200 },
  // the public status page: a well formed address is served (200), the page reads the chain in the browser
  { path: `/s/C${'A'.repeat(55)}`, status: 200 },
  { path: `/s/C${'A'.repeat(55)}?stack=stack2`, status: 200 },
  // the board's read: a plain GET that answers 200 with JSON (it reads the chain on our side; a failed reading is said inside the answer, not by a status)
  { path: '/api/board', status: 200, json: true },
  { path: '/no-such-page', status: 404 },
  // the design lab: temporary, kept out of search indexes, with its switches in the address. These requests leave with the lab.
  { path: '/lab', status: 200, noindex: true },
  { path: '/lab?palette=e&type=d&mark=4&mode=light&view=both', status: 200, noindex: true },
  { path: '/lab?palette=f&type=f&mark=7&button=paper&read=std&view=both', status: 200, noindex: true },
];

/** The design lab must tell search engines to stay away, in a header and in the page. Leaves with the lab. */
export function noindexProblems(headers: Headers, body: string): string[] {
  const problems: string[] = [];
  if (!/noindex/i.test(headers.get('x-robots-tag') ?? '')) problems.push('X-Robots-Tag: noindex is missing');
  if (!/<meta\s+name="robots"\s+content="[^"]*noindex[^"]*"/i.test(body)) problems.push('the robots meta tag with noindex is missing');
  return problems;
}

/** Problems with a JSON answer of the board: the content type, and a body that is an object with the board's lists. */
export function jsonProblems(contentType: string | null, body: string): string[] {
  const problems: string[] = [];
  if (contentType === null || !/^application\/json/i.test(contentType)) problems.push(`content type ${contentType === null ? 'missing' : `"${contentType}"`}, expected application/json`);
  try {
    const parsed = JSON.parse(body) as { stacks?: unknown; problems?: unknown; bot?: unknown };
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray(parsed.stacks) || !Array.isArray(parsed.problems) || typeof parsed.bot !== 'object') problems.push('the answer is JSON but is not a board (stacks, bot and problems are expected)');
  } catch {
    problems.push('the body is not JSON');
  }
  return problems;
}

export async function checkSite(base: string, development: boolean, fetcher: typeof fetch = fetch): Promise<HeaderReport[]> {
  const reports: HeaderReport[] = [];
  const nonces = new Set<string>();
  const chunkUrls = new Set<string>();
  for (const request of REQUESTS) {
    const label = request.headers === undefined ? request.path : `${request.path} (${Object.keys(request.headers).join(', ')})`;
    const response = await fetcher(new URL(request.path, base), { redirect: 'manual', ...(request.headers !== undefined ? { headers: request.headers } : {}) });
    const problems = headerProblems(response.headers, development);
    const body = await response.text();
    if (response.status !== request.status) problems.push(`status ${response.status}, expected ${request.status}`);
    if (request.json === true) problems.push(...jsonProblems(response.headers.get('content-type'), body));
    if (request.noindex === true) problems.push(...noindexProblems(response.headers, body));
    const nonce = nonceOf(response.headers.get('content-security-policy') ?? '');
    if (nonce !== undefined) {
      if (nonces.has(nonce)) problems.push('the nonce was used before: it must be fresh for every request');
      nonces.add(nonce);
      problems.push(...markupProblems(body, nonce, base));
      if (response.status === 200 && request.headers === undefined) for (const url of scriptUrls(body, base)) chunkUrls.add(url);
    }
    reports.push({ path: label, status: response.status, problems });
  }
  reports.push(await liveBundleReport([...chunkUrls].sort(), fetcher, development));
  return reports;
}

/** Downloads each chunk with a plain GET and applies the same host rule and content scans as check-bundle. */
export async function liveBundleReport(urls: string[], fetcher: typeof fetch, development = false): Promise<HeaderReport> {
  const chunks: { name: string; text: string }[] = [];
  const problems: string[] = [];
  for (const url of urls) {
    const response = await fetcher(url);
    if (response.status !== 200) problems.push(`${url}: status ${response.status}`);
    else chunks.push({ name: new URL(url).pathname, text: await response.text() });
  }
  // what is served must pass the same scans as the build: no secret shapes, no soft signer, no Buffer or environment reads, no secret paths
  if (!development) for (const chunk of chunks) for (const problem of [...bundleProblems(chunk.text), ...clientProblems(chunk.text)]) problems.push(`${chunk.name}: ${problem}`);
  const verdict = hostRuleVerdict(chunks);
  problems.push(...verdict.problems);
  return { path: `live bundle (${chunks.length} chunks, ${verdict.withHost} with the host rule)`, status: 200, problems };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const url = args.find((a) => !a.startsWith('--'));
  if (url === undefined) {
    console.error('usage: node scripts/check-site.ts <url> [--development]');
    process.exit(2);
  }
  const reports = await checkSite(url, args.includes('--development'));
  let count = 0;
  for (const report of reports) {
    for (const problem of report.problems) {
      console.error(`${report.path}: ${problem}`);
      count++;
    }
  }
  if (count > 0) {
    console.error(`check-site: ${count} problem(s) at ${url}`);
    process.exit(1);
  }
  console.log(`check-site: ${url} is as expected (${reports.length - 1} requests including a 404 and two prefetches, ${STATIC_HEADERS.length + 1} headers each; ${reports[reports.length - 1]?.path})`);
}

if (import.meta.main) await main();
