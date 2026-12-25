import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Enable local Miniflare/workerd bindings when explicitly requested via CLOUDFLARE_DEV=1 (npm run dev:cf).
if (process.env.NODE_ENV === "development" && process.env.CLOUDFLARE_DEV === "1") {
  initOpenNextCloudflareForDev();
}

const config: NextConfig = {
  output: "standalone",
  images: {
    unoptimized: true,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
};

export default config;
