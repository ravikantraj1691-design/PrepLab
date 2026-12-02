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
  // Exclude large packages from the serverless bundle. These packages are
  // still installed via npm and available at runtime via require(), but they
  // won't be inlined into the serverless function bundle. This prevents the
  // bundle from exceeding Vercel's 250MB function size limit.
  serverExternalPackages: [
    "z-ai-web-dev-sdk",
    "sharp",
    "xlsx",
    "@mdxeditor/editor",
    "pdf-lib",
    "docx",
    "react-syntax-highlighter",
    "recharts",
    "framer-motion",
    "@tanstack/react-table",
    "@dnd-kit/core",
    "@dnd-kit/sortable",
    "embla-carousel-react",
    "next-auth",
    "next-intl",
  ],
};

export default nextConfig;
