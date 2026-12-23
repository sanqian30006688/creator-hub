import type { NextConfig } from 'next'
const config: NextConfig = {
  devIndicators: false,
  // Handlers reject streams at 64,000 bytes. Keep the proxy's own buffer bounded too.
  experimental: { proxyClientMaxBodySize: '128kb' },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
      },
    ]
  },
  serverExternalPackages: ['@node-rs/argon2', 'pg'],
  turbopack: { root: process.cwd() },
}
export default config
