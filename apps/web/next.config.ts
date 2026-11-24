import path from 'node:path';
import type { NextConfig } from 'next';

const noindex = [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }];

/**
 * In production nginx sends /api/* to the API container before it reaches Next.js.
 * Locally, set API_PROXY_URL (e.g. http://localhost:4000) so the browser can call /api on
 * the same origin, exactly like production — no CORS needed.
 */
const apiProxy = process.env.API_PROXY_URL;

/**
 * Content-Security-Policy: only our own origin, Supabase (auth) and Cloudflare Turnstile.
 * Next.js needs inline scripts for hydration; dev mode also needs eval for fast refresh.
 */
const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const supabaseWs = supabase.replace(/^https:/, 'wss:');
const isDev = process.env.NODE_ENV !== 'production';
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://checkout.razorpay.com${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${supabase} ${supabaseWs} https://*.razorpay.com${isDev ? ' ws: http://localhost:*' : ''}`.trim(),
  // Razorpay Checkout opens in its own frames (payments page, bank/UPI flows).
  'frame-src https://challenges.cloudflare.com https://api.razorpay.com https://checkout.razorpay.com',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const config: NextConfig = {
  output: 'standalone',
  // Monorepo: trace dependencies from the repository root for the standalone build.
  outputFileTracingRoot: path.join(process.cwd(), '../../'),
  transpilePackages: ['@agex/shared'],
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return apiProxy ? [{ source: '/api/:path*', destination: `${apiProxy}/api/:path*` }] : [];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // Private areas must never be indexed by search engines.
      { source: '/app/:path*', headers: noindex },
      { source: '/admin/:path*', headers: noindex },
      { source: '/onboarding', headers: noindex },
      { source: '/invite/:path*', headers: noindex },
      { source: '/auth/:path*', headers: noindex },
      { source: '/partner-docs', headers: noindex },
    ];
  },
};

export default config;
