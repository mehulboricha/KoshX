import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    middlewareClientMaxBodySize: "512mb",
    proxyTimeout: 300_000,
  },
  async rewrites() {
    const backendUrl = process.env.KOSHX_BACKEND_URL || "http://localhost:8002";
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
