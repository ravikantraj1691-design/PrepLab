import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  reactStrictMode: false,
  // Remove output: "standalone" — it requires a copy step that vercel.json
  // doesn't run, causing the build to fail. Vercel handles output optimization
  // automatically without this flag.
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
