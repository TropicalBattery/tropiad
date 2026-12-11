import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import sharp, { type OutputInfo } from "sharp";

import { verifyGlyphCoverage } from "@/lib/creative/fonts";

export type VideoOverlayTextRegion = {
  name: string;
  text: string;
  fontSize: number;
  fontWeight?: number;
  lineCount?: number;
  lineHeight?: number;
  /** Expected bounding box of the text inside the 1080x1920 frame. */
  box: { x: number; y: number; w: number; h: number };
  /** Outer container bounds (e.g. pill rect or canvas) to verify zero clipping. */
  container: { x: number; y: number; w: number; h: number };
  /** Minimum contrast delta (0-255 luminance scale); default 40. */
  minContrastDelta?: number;
};

export type VideoVisualValidationIssue = {
  code:
    | "glyph_missing"
    | "overlay_corrupt"
    | "overlay_text_missing"
    | "overlay_text_collapsed"
    | "overlay_text_clipped"
    | "overlay_text_low_contrast"
    | "frame_extract_failed"
    | "frame_text_missing"
    | "frame_slate_blank";
  region: string;
  message: string;
};

export type VideoVisualValidationResult = {
  ok: boolean;
  issues: VideoVisualValidationIssue[];
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Pixel-level validation of a rendered video overlay or slate PNG.
 * Uses the isolated text-only RGBA PNG (`textOverlayPng`) alongside the
 * composited frame PNG (`compositedPng`) to detect:
 *  - missing / vanished glyphs
 *  - collapsed glyph height or width (e.g. missing-font tofu boxes)
 *  - horizontal or vertical clipping outside container / pill bounds
 *  - insufficient text-vs-background luminance contrast
 */
export async function validateVideoOverlayPng(params: {
  compositedPng: Buffer;
  textOverlayPng: Buffer;
  expectedWidth: number;
  expectedHeight: number;
  regions: VideoOverlayTextRegion[];
}): Promise<VideoVisualValidationResult> {
  const issues: VideoVisualValidationIssue[] = [];

  for (const region of params.regions) {
    const clean = region.text.trim();
    if (!clean) continue;
    const cov = verifyGlyphCoverage(clean, region.fontWeight ?? 700);
    if (!cov.ok) {
      issues.push({
        code: "glyph_missing",
        region: region.name,
        message: `Region "${region.name}" contains unsupported characters for bundled Roboto: ${cov.missingChars.join(", ")}`,
      });
    }
  }

  let compRaw: { data: Buffer; info: OutputInfo };
  let textRaw: { data: Buffer; info: OutputInfo };
  try {
    [compRaw, textRaw] = await Promise.all([
      sharp(params.compositedPng)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true }),
      sharp(params.textOverlayPng)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true }),
    ]);
  } catch (err) {
    return {
      ok: false,
      issues: [
        {
          code: "overlay_corrupt",
          region: "canvas",
          message: `Could not decode rendered video overlay PNG: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }

  const W = compRaw.info.width;
  const H = compRaw.info.height;
  if (
    W !== params.expectedWidth ||
    H !== params.expectedHeight ||
    textRaw.info.width !== W ||
    textRaw.info.height !== H
  ) {
    return {
      ok: false,
      issues: [
        {
          code: "overlay_corrupt",
          region: "canvas",
          message: `Overlay dimensions ${W}x${H} do not match expected ${params.expectedWidth}x${params.expectedHeight}.`,
        },
      ],
    };
  }

  const comp = compRaw.data;
  const text = textRaw.data;

  for (const region of params.regions) {
    const cleanLen = region.text.replace(/\s+/g, "").length;
    if (cleanLen === 0) continue;

    // Scan slightly wider than the container so we detect overflow/clipping outside the container!
    const scanPadX = 24;
    const scanPadY = 16;
    const x0 = clamp(Math.floor(region.container.x - scanPadX), 0, W - 1);
    const y0 = clamp(Math.floor(region.container.y - scanPadY), 0, H - 1);
    const x1 = clamp(
      Math.ceil(region.container.x + region.container.w + scanPadX),
      x0 + 1,
      W
    );
    const y1 = clamp(
      Math.ceil(region.container.y + region.container.h + scanPadY),
      y0 + 1,
      H
    );

    // Restrict vertical scan to the region's own vertical band (small +/-10px bleed check
    // without crossing into an adjacent stacked text line below/above).
    const rowY0 = clamp(
      Math.max(y0, Math.floor(region.box.y - 8)),
      0,
      H - 1
    );
    const rowY1 = clamp(
      Math.min(y1, Math.ceil(region.box.y + region.box.h + 8)),
      rowY0 + 1,
      H
    );

    let inkPixels = 0;
    let minInkX = W;
    let maxInkX = -1;
    let minInkY = H;
    let maxInkY = -1;

    let textLumSum = 0;
    let textLumCount = 0;
    let bgLumSum = 0;
    let bgLumCount = 0;

    const cLeft = region.container.x;
    const cRight = region.container.x + region.container.w;
    const cTop = region.container.y;
    const cBottom = region.container.y + region.container.h;

    for (let y = rowY0; y < rowY1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const idx = (y * W + x) * 4;
        const tAlpha = text[idx + 3];
        const cAlpha = comp[idx + 3];
        const lum = luminance(comp[idx], comp[idx + 1], comp[idx + 2]);

        if (tAlpha >= 80) {
          inkPixels += 1;
          if (x < minInkX) minInkX = x;
          if (x > maxInkX) maxInkX = x;
          if (y < minInkY) minInkY = y;
          if (y > maxInkY) maxInkY = y;
          if (tAlpha >= 170) {
            textLumSum += lum;
            textLumCount += 1;
          }
        } else if (
          tAlpha <= 15 &&
          cAlpha >= 140 &&
          x >= cLeft + 4 &&
          x <= cRight - 4 &&
          y >= cTop + 4 &&
          y <= cBottom - 4
        ) {
          bgLumSum += lum;
          bgLumCount += 1;
        }
      }
    }

    const minExpectedInk = Math.max(
      18,
      Math.round(cleanLen * region.fontSize * 0.42)
    );
    if (inkPixels < minExpectedInk || maxInkY < minInkY) {
      issues.push({
        code: "overlay_text_missing",
        region: region.name,
        message: `Video overlay "${region.name}" text is missing or unreadable (ink=${inkPixels}px, expected>=${minExpectedInk}px).`,
      });
      continue;
    }

    const renderedSpanY = maxInkY - minInkY + 1;
    const lineCount = region.lineCount ?? 1;
    const lineStep = region.fontSize * (region.lineHeight ?? 1.25);
    const minSpanY =
      lineCount <= 1
        ? Math.max(9, Math.round(region.fontSize * 0.45))
        : Math.max(
            14,
            Math.round(lineStep * (lineCount - 1) + region.fontSize * 0.42)
          );
    if (renderedSpanY < minSpanY) {
      issues.push({
        code: "overlay_text_collapsed",
        region: region.name,
        message: `Video overlay "${region.name}" glyph height (${renderedSpanY}px) collapsed below expected ${minSpanY}px for ${region.fontSize}px font.`,
      });
    }

    const renderedSpanX = maxInkX - minInkX + 1;
    const minSpanX = Math.max(
      10,
      Math.round(Math.min(cleanLen, 5) * region.fontSize * 0.25)
    );
    if (renderedSpanX < minSpanX) {
      issues.push({
        code: "overlay_text_collapsed",
        region: region.name,
        message: `Video overlay "${region.name}" horizontal span (${renderedSpanX}px) collapsed below readable minimum (${minSpanX}px).`,
      });
    }

    // Clipping check: text ink must remain inside its container pill/canvas!
    const clipTolerancePx = 2;
    if (
      minInkX < cLeft + clipTolerancePx ||
      maxInkX > cRight - clipTolerancePx ||
      minInkY < cTop + clipTolerancePx ||
      maxInkY > cBottom - clipTolerancePx
    ) {
      issues.push({
        code: "overlay_text_clipped",
        region: region.name,
        message: `Video overlay "${region.name}" text bounds [${minInkX}..${maxInkX}, ${minInkY}..${maxInkY}] clip outside container [${cLeft}..${cRight}, ${cTop}..${cBottom}].`,
      });
    }

    const minContrast = region.minContrastDelta ?? 40;
    if (textLumCount >= 12 && bgLumCount >= 24) {
      const textLum = textLumSum / textLumCount;
      const bgLum = bgLumSum / bgLumCount;
      const delta = Math.abs(textLum - bgLum);
      if (delta < minContrast) {
        issues.push({
          code: "overlay_text_low_contrast",
          region: region.name,
          message: `Video overlay "${region.name}" contrast delta ${delta.toFixed(1)} is below ${minContrast} (textLum=${textLum.toFixed(0)}, bgLum=${bgLum.toFixed(0)}).`,
        });
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

function extractFramePng(
  ffmpegBin: string,
  mp4Path: string,
  timestampSec: number,
  outPng: string
): boolean {
  try {
    execFileSync(
      ffmpegBin,
      [
        "-y",
        "-ss",
        String(Math.max(0, Number(timestampSec.toFixed(2)))),
        "-i",
        mp4Path,
        "-frames:v",
        "1",
        outPng,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    return fs.existsSync(outPng) && fs.statSync(outPng).size > 1000;
  } catch {
    return false;
  }
}

async function measureRegionBrightAndContrastPixels(
  pngPath: string,
  rect: { x: number; y: number; w: number; h: number },
  brightLumThreshold = 185,
  darkLumThreshold = 75
): Promise<{
  brightCount: number;
  darkCount: number;
  meanLum: number;
  minBrightY: number;
  maxBrightY: number;
  minBrightX: number;
  maxBrightX: number;
}> {
  const raw = await sharp(pngPath)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = raw.info.width;
  const H = raw.info.height;
  const data = raw.data;

  const x0 = clamp(Math.floor(rect.x), 0, W - 1);
  const y0 = clamp(Math.floor(rect.y), 0, H - 1);
  const x1 = clamp(Math.ceil(rect.x + rect.w), x0 + 1, W);
  const y1 = clamp(Math.ceil(rect.y + rect.h), y0 + 1, H);

  let brightCount = 0;
  let darkCount = 0;
  let lumSum = 0;
  let count = 0;
  let minBrightY = H;
  let maxBrightY = -1;
  let minBrightX = W;
  let maxBrightX = -1;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * W + x) * 3;
      const lum = luminance(data[idx], data[idx + 1], data[idx + 2]);
      lumSum += lum;
      count += 1;
      if (lum >= brightLumThreshold) {
        brightCount += 1;
        if (y < minBrightY) minBrightY = y;
        if (y > maxBrightY) maxBrightY = y;
        if (x < minBrightX) minBrightX = x;
        if (x > maxBrightX) maxBrightX = x;
      } else if (lum <= darkLumThreshold) {
        darkCount += 1;
      }
    }
  }

  return {
    brightCount,
    darkCount,
    meanLum: count > 0 ? lumSum / count : 0,
    minBrightY,
    maxBrightY,
    minBrightX,
    maxBrightX,
  };
}

/**
 * Verify actual decoded video frames extracted from the final muxed MP4
 * (not just SVG source presence) before a commercial can be marked Ready for Review.
 *
 * Inspects:
 *  1. An active captioned live-action frame (verifies dark pill + crisp bright caption text).
 *  2. Scene 5 Product Hero frame (verifies eyebrow, title, and spec cards rendered).
 *  3. Scene 6 Closing Brand Slate frame (verifies headline, red CTA pill with white CTA text, and tagline).
 */
export async function validateRenderedVideoFrames(params: {
  ffmpegBin: string;
  mp4Path: string;
  workDir: string;
  captionSample?: { timestampSec: number; boxY: number; boxH: number } | null;
  productHeroSampleSec?: number | null;
  brandClosingSampleSec?: number | null;
}): Promise<VideoVisualValidationResult> {
  const issues: VideoVisualValidationIssue[] = [];
  const checkDir = path.join(params.workDir, "_frame-checks");
  fs.mkdirSync(checkDir, { recursive: true });

  try {
    // 1. Live-action captioned frame check
    if (params.captionSample) {
      const capFrame = path.join(checkDir, "frame-caption.png");
      const extracted = extractFramePng(
        params.ffmpegBin,
        params.mp4Path,
        params.captionSample.timestampSec,
        capFrame
      );
      if (!extracted) {
        issues.push({
          code: "frame_extract_failed",
          region: "caption_frame",
          message: `Failed to extract captioned verification frame at t=${params.captionSample.timestampSec}s.`,
        });
      } else {
        const stats = await measureRegionBrightAndContrastPixels(
          capFrame,
          {
            x: 120,
            y: params.captionSample.boxY + 14,
            w: 840,
            h: params.captionSample.boxH - 28,
          },
          185,
          75
        );
        const spanY =
          stats.maxBrightY >= stats.minBrightY
            ? stats.maxBrightY - stats.minBrightY + 1
            : 0;
        if (stats.brightCount < 450 || spanY < 18 || stats.darkCount < 1500) {
          issues.push({
            code: "frame_text_missing",
            region: "caption_frame",
            message: `Rendered MP4 caption frame at t=${params.captionSample.timestampSec}s lacks legible caption text inside pill (brightPx=${stats.brightCount}, spanY=${spanY}px, darkPillPx=${stats.darkCount}).`,
          });
        }
      }
    }

    // 2. Scene 5 Product Hero frame check
    if (params.productHeroSampleSec != null) {
      const heroFrame = path.join(checkDir, "frame-hero.png");
      const extracted = extractFramePng(
        params.ffmpegBin,
        params.mp4Path,
        params.productHeroSampleSec,
        heroFrame
      );
      if (!extracted) {
        issues.push({
          code: "frame_extract_failed",
          region: "product_hero_frame",
          message: `Failed to extract Scene 5 product hero verification frame at t=${params.productHeroSampleSec}s.`,
        });
      } else {
        const titleStats = await measureRegionBrightAndContrastPixels(
          heroFrame,
          { x: 60, y: 1150, w: 960, h: 120 },
          170,
          65
        );
        const titleSpanY =
          titleStats.maxBrightY >= titleStats.minBrightY
            ? titleStats.maxBrightY - titleStats.minBrightY + 1
            : 0;
        if (titleStats.brightCount < 500 || titleSpanY < 18) {
          issues.push({
            code: "frame_text_missing",
            region: "product_hero_title",
            message: `Rendered MP4 Scene 5 product hero title is missing or collapsed (brightPx=${titleStats.brightCount}, spanY=${titleSpanY}px).`,
          });
        }

        const pillStats = await measureRegionBrightAndContrastPixels(
          heroFrame,
          { x: 90, y: 1315, w: 900, h: 100 },
          175,
          65
        );
        if (pillStats.brightCount < 450) {
          issues.push({
            code: "frame_text_missing",
            region: "product_hero_specs",
            message: `Rendered MP4 Scene 5 spec pills lack legible white typography (brightPx=${pillStats.brightCount}).`,
          });
        }
      }
    }

    // 3. Scene 6 Closing Brand Slate frame check
    if (params.brandClosingSampleSec != null) {
      const closeFrame = path.join(checkDir, "frame-closing.png");
      const extracted = extractFramePng(
        params.ffmpegBin,
        params.mp4Path,
        params.brandClosingSampleSec,
        closeFrame
      );
      if (!extracted) {
        issues.push({
          code: "frame_extract_failed",
          region: "brand_closing_frame",
          message: `Failed to extract Scene 6 closing slate verification frame at t=${params.brandClosingSampleSec}s.`,
        });
      } else {
        // Headline band
        const headStats = await measureRegionBrightAndContrastPixels(
          closeFrame,
          { x: 60, y: 890, w: 960, h: 100 },
          175,
          75
        );
        const headSpanY =
          headStats.maxBrightY >= headStats.minBrightY
            ? headStats.maxBrightY - headStats.minBrightY + 1
            : 0;
        if (headStats.brightCount < 550 || headSpanY < 22) {
          issues.push({
            code: "frame_text_missing",
            region: "brand_closing_headline",
            message: `Rendered MP4 Scene 6 closing headline is missing or collapsed (brightPx=${headStats.brightCount}, spanY=${headSpanY}px).`,
          });
        }

        // Red CTA pill interior — white CTA text must appear clearly on the red pill
        const ctaStats = await measureRegionBrightAndContrastPixels(
          closeFrame,
          { x: 110, y: 1095, w: 860, h: 104 },
          185,
          120
        );
        const ctaSpanY =
          ctaStats.maxBrightY >= ctaStats.minBrightY
            ? ctaStats.maxBrightY - ctaStats.minBrightY + 1
            : 0;
        if (ctaStats.brightCount < 450 || ctaSpanY < 16) {
          issues.push({
            code: "frame_text_missing",
            region: "brand_closing_cta",
            message: `Rendered MP4 Scene 6 CTA button text is missing or collapsed inside red pill (brightPx=${ctaStats.brightCount}, spanY=${ctaSpanY}px).`,
          });
        }

        // Tagline band
        const tagStats = await measureRegionBrightAndContrastPixels(
          closeFrame,
          { x: 60, y: 1270, w: 960, h: 70 },
          145,
          75
        );
        if (tagStats.brightCount < 350) {
          issues.push({
            code: "frame_text_missing",
            region: "brand_closing_tagline",
            message: `Rendered MP4 Scene 6 tagline is missing or unreadable (brightPx=${tagStats.brightCount}).`,
          });
        }
      }
    }
  } finally {
    try {
      fs.rmSync(checkDir, { recursive: true, force: true });
    } catch {
      // Non-fatal cleanup
    }
  }

  return { ok: issues.length === 0, issues };
}
