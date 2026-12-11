import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image (Vercel builds its own); traced from the
  // monorepo root.
  output: process.env.VERCEL ? undefined : 'standalone',
  outputFileTracingRoot: path.join(process.cwd(), '../../'),
  // The answer stream is server-sent events: never buffer it for compression.
  compress: false,
  transpilePackages: ['@cited/shared'],
  poweredByHeader: false,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
