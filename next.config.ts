import type { NextConfig } from "next";

// Extra hosts allowed to load dev-server assets (e.g. a Tailscale IP when testing from a phone).
const extraDevOrigins = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  devIndicators: false,
  // AGENTS.md is written by hand; `next dev` would otherwise add its own block.
  agentRules: false,
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  typescript: {
    ignoreBuildErrors: process.env.NEXT_E2E_SKIP_BUILD_TYPECHECK === "1",
  },
  allowedDevOrigins: ["127.0.0.1", ...extraDevOrigins],
  poweredByHeader: false,
  experimental: {
    typedEnv: true,
    // With a compile cache of several hundred MB on disk, the first request to a route can take
    // longer than a browser test waits. Those tests run without it (playwright.config.ts).
    turbopackFileSystemCacheForDev: process.env.NEXT_DEV_DISK_CACHE !== "off",
    // src/proxy.ts makes Next copy each non-GET request body before routing, and the copy stops
    // at this size (10 MiB by default). It must exceed the largest upload: a screenshot job.
    proxyClientMaxBodySize: 42 * 1024 * 1024,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
