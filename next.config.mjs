const GLOBAL_PLATFORM_EXCLUDES = [
  "./node_modules/onnxruntime-node/bin/napi-v3/darwin/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v3/win32/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v3/linux/arm64/**/*",
  "./node_modules/onnxruntime-web/**/*",
  "./reports/**/*",
];

const HEAVY_VIDEO_EXCLUDES = [
  "./node_modules/ffmpeg-static/**/*",
  "./node_modules/kokoro-js/**/*",
  "./node_modules/@huggingface/transformers/**/*",
  "./node_modules/onnxruntime-node/**/*",
  "./node_modules/onnxruntime-common/**/*",
  "./node_modules/onnxruntime-web/**/*",
  "./node_modules/phonemizer/**/*",
  "./assets/audio/**/*",
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  webpack: (config) => {
    // Konva's Node entry optionally requires the native `canvas` package.
    // The Creative Center editor is browser-only; keep production builds from
    // resolving that optional native dependency.
    config.resolve.alias = {
      ...config.resolve.alias,
      canvas: false,
    };
    return config;
  },
  // Next.js 14.2.x: outputFileTracingIncludes, outputFileTracingExcludes, and
  // serverComponentsExternalPackages live under experimental (stabilized in Next.js 15).
  experimental: {
    // Keep native bindings & ML/audio binaries out of webpack bundles so
    // Linux x64 binaries load cleanly from node_modules at runtime on Vercel.
    serverComponentsExternalPackages: [
      "sharp",
      "@img/sharp-linux-x64",
      "@img/sharp-libvips-linux-x64",
      "opentype.js",
      "ffmpeg-static",
      "kokoro-js",
      "@huggingface/transformers",
      "onnxruntime-node",
      "phonemizer",
    ],
    // Scope heavy video dependencies (FFmpeg, Kokoro ONNX, Transformers, music)
    // strictly to the isolated /api/internal/video-worker execution route.
    // Ordinary image/cron routes receive only Sharp Linux x64 bindings.
    outputFileTracingIncludes: {
      "/api/posts/[id]/approve": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/creative/documents": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/creative/documents/[id]/preview": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/creative/documents/[id]/download": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/creative/backgrounds": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
      ],
      "/api/posts/[id]/retry-production": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/posts/[id]/resume-production": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/posts/[id]/carousel/retry-slide": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/cron/advance-runs": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/admin/clients/[slug]/run-now": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/admin/live-uat/advance-post": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./assets/fonts/**/*",
      ],
      "/api/internal/video-worker": [
        "./node_modules/sharp/**/*",
        "./node_modules/@img/sharp-linux-x64/**/*",
        "./node_modules/@img/sharp-libvips-linux-x64/**/*",
        "./node_modules/ffmpeg-static/**/*",
        "./node_modules/kokoro-js/**/*",
        "./node_modules/phonemizer/**/*",
        "./node_modules/@huggingface/transformers/**/*",
        "./node_modules/onnxruntime-node/package.json",
        "./node_modules/onnxruntime-node/dist/**/*",
        "./node_modules/onnxruntime-node/bin/napi-v3/linux/x64/**/*",
        "./node_modules/onnxruntime-common/**/*",
        "./assets/audio/**/*",
        "./assets/fonts/**/*",
        "./public/tbc-logo.png",
      ],
    },
    outputFileTracingExcludes: {
      // Globally exclude non-Linux native ONNX binaries, browser-only ORT,
      // and local ignored report directories from ALL serverless functions.
      "*": GLOBAL_PLATFORM_EXCLUDES,
      "/**": GLOBAL_PLATFORM_EXCLUDES,
      // Keep heavy video dependencies strictly isolated from ordinary API & page routes
      // (Next.js 14 picomatch uses contains:true, so route prefixes cleanly exclude
      // every non-worker route without stripping /api/internal/video-worker).
      "/api/admin": HEAVY_VIDEO_EXCLUDES,
      "/api/auth": HEAVY_VIDEO_EXCLUDES,
      "/api/cron": HEAVY_VIDEO_EXCLUDES,
      "/api/cycles": HEAVY_VIDEO_EXCLUDES,
      "/api/dashboard": HEAVY_VIDEO_EXCLUDES,
      "/api/overstock": HEAVY_VIDEO_EXCLUDES,
      "/api/posts": HEAVY_VIDEO_EXCLUDES,
      "/api/promotions": HEAVY_VIDEO_EXCLUDES,
      "/api/creative": HEAVY_VIDEO_EXCLUDES,
      "/api/webhook": HEAVY_VIDEO_EXCLUDES,
      "/dashboard": HEAVY_VIDEO_EXCLUDES,
      "/admin": HEAVY_VIDEO_EXCLUDES,
      "/login": HEAVY_VIDEO_EXCLUDES,
      "/onboard": HEAVY_VIDEO_EXCLUDES,
      "/phase3-preview": HEAVY_VIDEO_EXCLUDES,
      "/(auth)": HEAVY_VIDEO_EXCLUDES,
      "/(dashboard)": HEAVY_VIDEO_EXCLUDES,
      "/_not-found": HEAVY_VIDEO_EXCLUDES,
    },
  },
};

export default nextConfig;
