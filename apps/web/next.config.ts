import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// Local development: share the repository-root .env with migrations and tests.
// Production gets its variables from the hosting environment, never from a file.
const rootEnv = resolve(process.cwd(), '../../.env');
if (process.env.NODE_ENV !== 'production' && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const config: NextConfig = {
  transpilePackages: ['@kantora/db', '@kantora/domain'],
  // pdfkit reads its own data files and fonts from disk at run time; xmllint-wasm loads
  // its .wasm file next to itself and runs it in a worker thread (ADR-0060).
  serverExternalPackages: ['@node-rs/argon2', 'pg', 'pdfkit', 'xmllint-wasm'],
  poweredByHeader: false,
  // The container image (deploy/Dockerfile) takes only the files the server needs.
  ...(process.env.NEXT_STANDALONE === '1'
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: resolve(process.cwd(), '../..'),
        // Read from disk by lib/export/pdf.ts, which the tracing cannot see.
        outputFileTracingIncludes: {
          '/**': [
            './node_modules/dejavu-fonts-ttf/{package.json,ttf/DejaVuSans.ttf,ttf/DejaVuSans-Bold.ttf}',
          ],
        },
      }
    : {}),
  // `next dev` prints the arguments of server actions, with what was typed in the form.
  logging: { serverFunctions: false },
  // Project rules for AI assistants live in the root CLAUDE.md, not in a generated file.
  agentRules: false,
  // Import files (ADR-0017) are sent to a server action: up to 10 MB, checked again there.
  experimental: { serverActions: { bodySizeLimit: '11mb' } },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
