/** @type {import('next').NextConfig} */
const nextConfig = {
  // Next.js 14.2.x: outputFileTracingIncludes / serverComponentsExternalPackages
  // live under experimental (stabilized to top-level in Next.js 15).
  experimental: {
    // Keep sharp's native bindings out of the webpack/NFT bundle so linux-x64
    // libvips loads from node_modules at runtime on Vercel.
    // ffmpeg-static stays a local/devDependency and must NOT be traced into
    // general API routes — programmatic video uses an isolated worker/route
    // only after Linux packaging acceptance (CREATIVE_VIDEO_ENABLED=false).
    serverComponentsExternalPackages: [
      "sharp",
      "@img/sharp-linux-x64",
      "@img/sharp-libvips-linux-x64",
      "ffmpeg-static",
    ],
    // NFT often traces @img/sharp-linux-x64 but not sibling libvips (.so).
    // Include both under image-producing functions only — never ffmpeg here.
    outputFileTracingIncludes: {
      "/api/posts/[id]/approve": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
      ],
      "/api/cron/advance-runs": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
      ],
      "/api/admin/clients/[slug]/run-now": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
      ],
    },
  },
};

export default nextConfig;
