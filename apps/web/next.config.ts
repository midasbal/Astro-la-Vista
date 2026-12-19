import type { NextConfig } from 'next';
import { STATIC_HEADERS } from '@astro/chain/headers';

const config: NextConfig = {
  // The workspace packages export TypeScript source, so Next compiles them with the app.
  transpilePackages: ['@astro/chain', '@astro/wallet'],
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: '/:path*', headers: STATIC_HEADERS.map((h) => ({ key: h.key, value: h.value })) },
    ];
  },
};

export default config;
