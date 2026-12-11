// Runs before every page: makes a fresh nonce and sets the content security policy built by @astro/chain.
// Next reads the nonce from the policy and puts it on its own scripts and styles. File name and API: Next 16 "proxy".
import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp } from '@astro/chain/headers';

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp({ nonce, development: process.env.NODE_ENV === 'development' });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

// Every request that can return HTML goes through the proxy, prefetches included: a prefetch without the header would be
// a page without a policy. Only built static files, which are not documents, are skipped.
export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
