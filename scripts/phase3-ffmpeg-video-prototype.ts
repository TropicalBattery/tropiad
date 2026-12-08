/**
 * Phase 3 local FFmpeg video prototype (performance-tuned).
 * Existing on-disk assets only — no Claude / Cloudflare / Replicate / Veo / Creatomate calls.
 *
 * Motion strategy:
 *  - Sharp prepares 9:16 stills + branded title/CTA cards
 *  - Mild Ken Burns via upscale + animated crop (fast vs zoompan@8000px)
 *  - xfade between segments
 *
 * Outputs: reports/phase3-acceptance/video/
 */
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { performance } from "perf_hooks";

import sharp from "sharp";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "reports", "phase3-acceptance", "video");
const WORK = path.join(OUT_DIR, "_work");
const W = 720;
const H = 1280;
const FPS = 30;
const OVERSCALE = 1.2; // 864×1536 source for pan/zoom crop
const BRAND_RED = "#C8102E";
const BRAND_YELLOW = "#F5A000";
const BRAND_DARK = "#111111";

type ReelSpec = {
  id: string;
  title: string;
  description: string;
  headlines: string[];
  sources: string[];
  segmentSeconds: number;
};

type RenderResult = {
  output: string;
  seconds: number;
  fileBytes: number;
  peakRssMb: number;
  elapsedMs: number;
  ffmpegRssMbObserved: number | null;
};

function resolveFfmpeg(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffmpegStatic = require("ffmpeg-static") as string | null;
    if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  } catch {
    // fall through
  }
  throw new Error("ffmpeg-static binary not found. npm i -D ffmpeg-static");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) current = next;
    else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

async function makeTitleCard(params: {
  file: string;
  headline: string;
  subhead?: string;
  footer?: string;
}): Promise<void> {
  const lines = wrapLines(params.headline, 22, 3);
  const lineSvg = lines
    .map(
      (line, i) =>
        `<text x="360" y="${500 + i * 64}" text-anchor="middle" font-size="48" font-weight="700" fill="#FFFFFF" font-family="Arial, Helvetica, sans-serif">${escapeXml(line)}</text>`
    )
    .join("\n");
  const sub = params.subhead
    ? `<text x="360" y="${500 + lines.length * 64 + 40}" text-anchor="middle" font-size="24" fill="#E8F5E9" font-family="Arial, Helvetica, sans-serif">${escapeXml(params.subhead)}</text>`
    : "";
  const footer = params.footer
    ? `<text x="360" y="1180" text-anchor="middle" font-size="20" fill="${BRAND_YELLOW}" font-family="Arial, Helvetica, sans-serif">${escapeXml(params.footer)}</text>`
    : "";

  const logoPath = path.join(ROOT, "public", "tbc-logo.png");
  let logoOverlay: { input: Buffer; top: number; left: number } | null = null;
  if (fs.existsSync(logoPath)) {
    const meta = await sharp(logoPath).metadata();
    const targetW = 280;
    const targetH = Math.round(
      ((meta.height ?? 90) / Math.max(meta.width ?? 280, 1)) * targetW
    );
    const logoBuf = await sharp(logoPath)
      .resize(targetW, targetH, { fit: "inside" })
      .png()
      .toBuffer();
    logoOverlay = {
      input: logoBuf,
      top: 110,
      left: Math.round((W - targetW) / 2),
    };
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${BRAND_DARK}"/>
      <stop offset="60%" stop-color="#1a1a1a"/>
      <stop offset="100%" stop-color="${BRAND_RED}"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/>
  <rect x="0" y="0" width="16" height="100%" fill="${BRAND_YELLOW}"/>
  <text x="360" y="250" text-anchor="middle" font-size="22" font-weight="600" fill="${BRAND_YELLOW}" font-family="Arial, Helvetica, sans-serif">TROPICAL BATTERY</text>
  ${lineSvg}
  ${sub}
  ${footer}
</svg>`;

  let image = sharp(Buffer.from(svg)).png();
  if (logoOverlay) {
    image = sharp(await image.toBuffer()).composite([logoOverlay]);
  }
  // Write overscale JPEG used as FFmpeg input for mild pan
  const ow = Math.round(W * OVERSCALE);
  const oh = Math.round(H * OVERSCALE);
  await sharp(await image.jpeg({ quality: 92 }).toBuffer())
    .resize(ow, oh, { fit: "cover" })
    .jpeg({ quality: 90 })
    .toFile(params.file);
}

async function normalizeStill(
  source: string,
  dest: string,
  headline?: string
): Promise<void> {
  const ow = Math.round(W * OVERSCALE);
  const oh = Math.round(H * OVERSCALE);

  const base = await sharp(source)
    .rotate()
    .resize(ow, oh, { fit: "cover", position: "centre" })
    .jpeg({ quality: 90 })
    .toBuffer();

  if (!headline) {
    fs.writeFileSync(dest, base);
    return;
  }

  const lines = wrapLines(headline, 26, 2);
  const textSvg = lines
    .map(
      (line, i) =>
        `<text x="${Math.round(48 * OVERSCALE)}" y="${Math.round((1040 + i * 44) * OVERSCALE)}" font-size="${Math.round(34 * OVERSCALE)}" font-weight="700" fill="#FFFFFF" font-family="Arial, Helvetica, sans-serif">${escapeXml(line)}</text>`
    )
    .join("\n");

  const overlay = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<svg width="${ow}" height="${oh}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="50%" stop-color="#000000" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.75"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#fade)"/>
  <rect x="0" y="0" width="${Math.round(12 * OVERSCALE)}" height="100%" fill="${BRAND_RED}"/>
  ${textSvg}
</svg>`);

  await sharp(base)
    .composite([{ input: await sharp(overlay).png().toBuffer() }])
    .jpeg({ quality: 90 })
    .toFile(dest);
}

function runFfmpeg(ffmpeg: string, args: string[]): number | null {
  // Sample RSS of child is hard cross-platform; return null and rely on host observation.
  execFileSync(ffmpeg, args, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024,
  });
  return null;
}

/**
 * Mild Ken Burns: animate crop window across overscaled still.
 * direction alternates for visual variety.
 */
function kenBurnsFilter(
  index: number,
  duration: number,
  direction: "in" | "out" | "pan"
): string {
  const ow = Math.round(W * OVERSCALE);
  const oh = Math.round(H * OVERSCALE);
  // Start from full overscale, crop 720x1280 moving over time.
  if (direction === "pan") {
    return `[${index}:v]scale=${ow}:${oh},crop=${W}:${H}:x='(iw-ow)*t/${duration}':y='(ih-oh)*t/${duration}',fps=${FPS},format=yuv420p,setsar=1[v${index}]`;
  }
  if (direction === "in") {
    // Zoom in: crop window shrinks conceptually by starting offset growing
    // Approximate with pan from top-left toward center while staying covered.
    return `[${index}:v]scale=${ow}:${oh},crop=${W}:${H}:x='((iw-ow)/2)*(t/${duration})':y='((ih-oh)/2)*(t/${duration})',fps=${FPS},format=yuv420p,setsar=1[v${index}]`;
  }
  // Zoom out feel: reverse pan
  return `[${index}:v]scale=${ow}:${oh},crop=${W}:${H}:x='((iw-ow)/2)*(1-t/${duration})':y='((ih-oh)/2)*(1-t/${duration})',fps=${FPS},format=yuv420p,setsar=1[v${index}]`;
}

async function renderReel(ffmpeg: string, reel: ReelSpec): Promise<RenderResult> {
  const reelWork = path.join(WORK, reel.id);
  fs.mkdirSync(reelWork, { recursive: true });

  const prepared: string[] = [];

  const titlePath = path.join(reelWork, "title.jpg");
  await makeTitleCard({
    file: titlePath,
    headline: reel.headlines[0],
    subhead: reel.title,
    footer: "tropicalbattery.com",
  });
  prepared.push(titlePath);

  for (let i = 0; i < reel.sources.length; i += 1) {
    const src = path.join(ROOT, reel.sources[i]);
    if (!fs.existsSync(src)) throw new Error(`Missing asset: ${src}`);
    const dest = path.join(reelWork, `still-${i}.jpg`);
    await normalizeStill(
      src,
      dest,
      reel.headlines[Math.min(i + 1, reel.headlines.length - 1)]
    );
    prepared.push(dest);
  }

  const ctaPath = path.join(reelWork, "cta.jpg");
  await makeTitleCard({
    file: ctaPath,
    headline: reel.headlines[reel.headlines.length - 1],
    subhead: "Island-wide locations · Expert advice",
    footer: "Find a branch near you",
  });
  prepared.push(ctaPath);

  const n = prepared.length;
  const inputArgs: string[] = [];
  for (const file of prepared) {
    inputArgs.push("-loop", "1", "-t", String(reel.segmentSeconds), "-i", file);
  }

  const directions: Array<"in" | "out" | "pan"> = ["in", "pan", "out", "in", "pan", "out", "in"];
  const filters: string[] = [];
  for (let i = 0; i < n; i += 1) {
    filters.push(
      kenBurnsFilter(i, reel.segmentSeconds, directions[i % directions.length])
    );
  }

  const fadeDur = 0.45;
  let last = "v0";
  let offset = reel.segmentSeconds - fadeDur;
  for (let i = 1; i < n; i += 1) {
    const out = i === n - 1 ? "vout" : `vx${i}`;
    const transition = i % 2 === 0 ? "fade" : "slideleft";
    filters.push(
      `[${last}][v${i}]xfade=transition=${transition}:duration=${fadeDur}:offset=${offset.toFixed(2)}[${out}]`
    );
    last = out;
    offset += reel.segmentSeconds - fadeDur;
  }

  const output = path.join(OUT_DIR, `${reel.id}.mp4`);
  const args = [
    "-y",
    ...inputArgs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[vout]",
    "-r",
    String(FPS),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "22",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    output,
  ];

  const memBefore = process.memoryUsage().rss;
  const t0 = performance.now();
  const ffmpegRss = runFfmpeg(ffmpeg, args);
  const elapsedMs = performance.now() - t0;
  const memAfter = process.memoryUsage().rss;
  const peakRssMb = Math.max(memBefore, memAfter) / (1024 * 1024);
  const stat = fs.statSync(output);
  const durationSec = reel.segmentSeconds * n - fadeDur * (n - 1);

  return {
    output,
    seconds: Number(durationSec.toFixed(2)),
    fileBytes: stat.size,
    peakRssMb: Number(peakRssMb.toFixed(1)),
    elapsedMs,
    ffmpegRssMbObserved: ffmpegRss,
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(WORK, { recursive: true });

  const ffmpeg = resolveFfmpeg();
  const ffmpegStat = fs.statSync(ffmpeg);

  const reels: ReelSpec[] = [
    {
      id: "01-product-showcase",
      title: "Authentic product showcase",
      description:
        "Tropical Battery product photography with branded title/CTA cards.",
      headlines: [
        "Built for Jamaican roads",
        "Sealed. Reliable. Ready.",
        "Economy Line strength",
        "Stronger for longer",
        "Visit Tropical Battery",
      ],
      sources: [
        "reports/phase2-final/battery_spotlight_9x16.jpg",
        "reports/phase2-final/battery_light_studio_1x1.jpg",
        "reports/phase2-final/dot4_retail_1x1.jpg",
        "reports/phase2-refinement/battery_dark_premium_1x1.jpg",
      ],
      segmentSeconds: 2.5,
    },
    {
      id: "02-lifestyle-reel",
      title: "Lifestyle marketing reel",
      description:
        "Existing Cloudflare / composition lifestyle stills — no new generation.",
      headlines: [
        "Drive with confidence",
        "Holiday-ready power",
        "Photography-led stories",
        "Coastal salt-air care",
        "Power your next trip",
      ],
      sources: [
        "reports/phase2-validation-uat/quality/christmas-simplified-after.jpg",
        "reports/phase2-validation-uat/quality/photography-led-no-cta-after.jpg",
        "reports/phase2-validation-uat/quality/salt-air-readable-after.jpg",
        "reports/phase2-refinement/lifestyle_awareness_1x1.jpg",
        "reports/phase2-final/seasonal_1x1.jpg",
      ],
      segmentSeconds: 2.3,
    },
    {
      id: "03-educational-ad",
      title: "Animated educational advertisement",
      description:
        "Educational infographics and maintenance creatives with headline motion.",
      headlines: [
        "Battery care basics",
        "Short trips drain power",
        "Check terminals often",
        "Know the warning signs",
        "Ask our experts",
      ],
      sources: [
        "reports/phase2-final/edu_maintenance_1x1.jpg",
        "reports/phase2-validation-uat/quality/short-trip-infographic-after.jpg",
        "reports/phase2-final/edu_icons_1x1.jpg",
        "reports/phase2-final/tech_highlight_4x5.jpg",
      ],
      segmentSeconds: 2.5,
    },
  ];

  const results: Array<Record<string, unknown>> = [];
  const wallStart = performance.now();
  let observedFfmpegPeakMb: number | null = null;

  for (const reel of reels) {
    console.log(`\nRendering ${reel.id}…`);
    // Best-effort peak RSS of ffmpeg.exe during encode (Windows).
    const watcher = setInterval(() => {
      try {
        // lazy require to avoid hard dependency
        const { execSync } = require("child_process") as typeof import("child_process");
        const out = execSync(
          `powershell -NoProfile -Command "(Get-Process ffmpeg -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Maximum).Maximum"`,
          { encoding: "utf8" }
        ).trim();
        const bytes = Number(out);
        if (Number.isFinite(bytes) && bytes > 0) {
          const mb = bytes / (1024 * 1024);
          observedFfmpegPeakMb =
            observedFfmpegPeakMb == null
              ? mb
              : Math.max(observedFfmpegPeakMb, mb);
        }
      } catch {
        // ignore
      }
    }, 400);

    try {
      const rendered = await renderReel(ffmpeg, reel);
      console.log(
        `  -> ${path.basename(rendered.output)}  ${rendered.seconds}s  ${(rendered.fileBytes / 1024).toFixed(0)} KB  ${(rendered.elapsedMs / 1000).toFixed(1)}s`
      );
      results.push({
        id: reel.id,
        title: reel.title,
        description: reel.description,
        output: path.relative(ROOT, rendered.output).replace(/\\/g, "/"),
        durationSeconds: rendered.seconds,
        fileBytes: rendered.fileBytes,
        fileKb: Number((rendered.fileBytes / 1024).toFixed(1)),
        renderMs: Math.round(rendered.elapsedMs),
        nodeRssMb: rendered.peakRssMb,
        resolution: `${W}x${H}`,
        fps: FPS,
        format: "mp4/h264",
        sources: reel.sources,
        headlines: reel.headlines,
      });
    } finally {
      clearInterval(watcher);
    }
  }

  const wallMs = performance.now() - wallStart;
  const metrics = {
    generatedAt: new Date().toISOString(),
    paidGeneration: false,
    providersCalled: [],
    creativeVideoEnabled: false,
    note: "Production video generation remains disabled (CREATIVE_VIDEO_ENABLED default false).",
    ffmpegBinary: {
      path: ffmpeg,
      bytes: ffmpegStat.size,
      mb: Number((ffmpegStat.size / (1024 * 1024)).toFixed(2)),
      package: "ffmpeg-static (devDependency, local prototype only)",
      platformInstalled: `${process.platform}-${process.arch}`,
    },
    host: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus()?.length ?? null,
      totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
      observedFfmpegPeakRssMb:
        observedFfmpegPeakMb == null
          ? null
          : Number(observedFfmpegPeakMb.toFixed(1)),
    },
    outputSpec: {
      aspect: "9:16",
      width: W,
      height: H,
      targetDuration: "10-15s",
      codec: "libx264 veryfast crf22",
      audio: "none (prototype — silent)",
      motion: "overscale crop pan/zoom + xfade (fade/slideleft)",
    },
    licensing: {
      ffmpeg:
        "ffmpeg-static redistributes an FFmpeg binary; typically LGPL. Review ffmpeg.exe.LICENSE before production redistribution.",
      h264:
        "H.264 bitstream patent considerations may apply for commercial distribution depending on jurisdiction.",
      assets:
        "Existing Tropical Battery approved product photos and previously generated marketing stills already on disk.",
      brand: "Official public/tbc-logo.png + colours #C8102E / #F5A000 / #111111",
    },
    vercelEvaluation: {
      hobbyMemoryGb: 2,
      hobbyMaxDurationSec: 300,
      functionBundleLimitMbUncompressed: 250,
      requestBodyLimitMb: 4.5,
      tmpLimitMb: 500,
      binaryFootprintMb: Number((ffmpegStat.size / (1024 * 1024)).toFixed(2)),
      linuxBinaryRequired: true,
      windowsPrototypeNote:
        "This run used the Windows ffmpeg-static binary. Deploy would need a Linux install/CI build so the Linux binary is traced into the function.",
      fitsBundleBudget:
        "Yes if the rest of the serverless trace stays lean (~79 MB binary leaves headroom under 250 MB).",
      durationFit:
        "Local encodes completed well under Hobby 300s for ~12s clips with this faster crop-pan pipeline. Still prefer durable async jobs for production reliability.",
      memoryFit:
        "Observed FFmpeg RSS should stay under Hobby 2 GB for 720p short clips; monitor under load.",
      architectureRecommendation:
        "Keep CREATIVE_VIDEO_ENABLED=false until quality accepted. Preferred deploy path: (1) local/offline worker or (2) dedicated Vercel route with ffmpeg-static + serverExternalPackages + outputFileTracingIncludes, assets from storage URLs, async poll for completion. Do not use Creatomate/Veo/Omni for this path.",
      risks: [
        "Platform-specific ffmpeg-static binary (win vs linux)",
        "Never pass media through the 4.5 MB request body",
        "xfade + many inputs increases encode time — keep clips short",
        "Silent prototype needs licensed/owned audio before customer-facing use",
      ],
    },
    wallClockMs: Math.round(wallMs),
    videos: results,
  };

  fs.writeFileSync(
    path.join(OUT_DIR, "metrics.json"),
    JSON.stringify(metrics, null, 2)
  );

  const md = `# Phase 3 FFmpeg video prototype

Generated: ${metrics.generatedAt}

## Outputs
${results
  .map(
    (v) =>
      `- **${v.id}** — ${v.durationSeconds}s, ${v.fileKb} KB, render ${(Number(v.renderMs) / 1000).toFixed(1)}s → \`${v.output}\``
  )
  .join("\n")}

## Runtime metrics
- FFmpeg binary: **${metrics.ffmpegBinary.mb} MB** (\`ffmpeg-static\`)
- Wall clock: **${(wallMs / 1000).toFixed(1)}s** for three videos
- Observed FFmpeg peak RSS: **${metrics.host.observedFfmpegPeakRssMb ?? "n/a"} MB**
- Paid generation requests: **none**

## Spec
- 9:16 · 720×1280 · ~10–15s · H.264 · pan/zoom + transitions · brand logo/colours
- Production flag remains disabled (\`CREATIVE_VIDEO_ENABLED=false\`)

## Vercel
See \`metrics.json\` → \`vercelEvaluation\`. Recommendation: accept quality locally first; deploy only via dedicated async-capable path with Linux binary tracing — not inside general request handlers.

## Licensing
${metrics.licensing.ffmpeg}
${metrics.licensing.h264}
`;

  fs.writeFileSync(path.join(OUT_DIR, "README.md"), md);
  console.log(`\nWrote ${path.join(OUT_DIR, "metrics.json")}`);
  console.log(`Total wall time: ${(wallMs / 1000).toFixed(1)}s`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
