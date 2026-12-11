import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image; traced from the monorepo root.
  output: 'standalone',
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
