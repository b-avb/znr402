import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

const securityHeaders = [
  {
    key: "X-DNS-Prefetch-Control",
    value: "on",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), browsing-topics=()",
  },
];

/** @param {string} phase */
export default function createNextConfig(phase) {
  /** @type {import('next').NextConfig} */
  const nextConfig = {
    distDir:
      process.env.NEXT_DIST_DIR ||
      (phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next"),
    reactStrictMode: true,
    poweredByHeader: false,
    transpilePackages: ["@znr402/mcp"],
    async headers() {
      return [
        {
          source: "/(.*)",
          headers: securityHeaders,
        },
      ];
    },
    webpack: (config, { isServer, webpack }) => {
      if (!isServer) {
        config.plugins.push(
          new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
            resource.request = resource.request.replace(/^node:/, "");
          }),
        );
        config.resolve.fallback = {
          ...config.resolve.fallback,
          fs: false,
          net: false,
          dns: false,
          "dns/promises": false,
          tls: false,
          os: false,
          path: false,
        };
      }
      return config;
    },
  };

  return nextConfig;
}
