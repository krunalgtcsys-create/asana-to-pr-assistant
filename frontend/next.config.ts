import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { proxyTimeout: 200_000 },
  async rewrites() {
    const origin = (process.env.API_ORIGIN ?? "http://127.0.0.1:4321").replace(/\/$/, "");
    return [{ source: "/api/:path*", destination: `${origin}/api/:path*` }];
  },
};
export default config;
