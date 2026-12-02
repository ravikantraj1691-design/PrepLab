import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  reactStrictMode: false,
  serverExternalPackages: [
    "@mdxeditor/editor",
    "pdf-lib",
    "docx",
    "react-syntax-highlighter",
    "recharts",
    "framer-motion",
    "xlsx",
    "sharp",
  ],
};

export default nextConfig;
