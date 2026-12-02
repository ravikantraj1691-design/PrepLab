import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  reactStrictMode: false,
  // Exclude z-ai-web-dev-sdk from the serverless bundle — it's a large package
  // (~200MB with all its deps) that exceeds Vercel's 250MB function size limit
  // when bundled. The package is still installed via npm and available at
  // runtime via require(), but it won't be inlined into the serverless function
  // bundle. This is safe because the prep pipeline only uses it when
  // canRunPipelineLocally() returns true (sandbox only), and the dynamic import
  // (await import("@/lib/prep/pipeline")) means it's loaded on-demand, not at
  // module initialization time.
  serverExternalPackages: ["z-ai-web-dev-sdk"],
};

export default nextConfig;
