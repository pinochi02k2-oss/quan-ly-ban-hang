import path from 'node:path';
import type { NextConfig } from 'next';
import { contentSecurityPolicy } from './src/lib/security-headers';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: contentSecurityPolicy(process.env.NODE_ENV === 'production') },
  ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }] : []),
];

// The container build (Dockerfile, target `web`) sets LSC_NEXT_STANDALONE=1: Next.js then writes a self-contained
// server with only the files it traced, from the repository root (npm workspaces). `next start` keeps the default.
const standalone = process.env.LSC_NEXT_STANDALONE === '1';

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  ...(standalone ? { output: 'standalone' as const, outputFileTracingRoot: path.join(__dirname, '../..') } : {}),
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
