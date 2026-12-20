import type { NextConfig } from 'next';
import { STATIC_HEADERS } from '@astro/chain/headers';
import { RENAMED } from './src/site/renamed.ts';

const config: NextConfig = {
  // The workspace packages export TypeScript source, so Next compiles them with the app.
  transpilePackages: ['@astro/chain', '@astro/wallet'],
  poweredByHeader: false,
  reactStrictMode: true,
  // The pages were renamed to say what they are. Every old address answers with a permanent redirect to the new one; Next keeps the rest of the
  // path and the query string (a page's own #fragment stays in the browser). The old names stay for as long as anyone may have a link.
  async redirects() {
    return RENAMED.flatMap(([from, to]) => [
      { source: from, destination: to, permanent: true },
      { source: `${from}/:path*`, destination: `${to}/:path*`, permanent: true },
    ]);
  },
  async headers() {
    return [
      { source: '/:path*', headers: STATIC_HEADERS.map((h) => ({ key: h.key, value: h.value })) },
    ];
  },
};

export default config;
