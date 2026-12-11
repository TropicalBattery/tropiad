import sharp, { type Metadata } from "sharp";

import type { LayoutValidationIssue } from "@/lib/creative/validate-layout";
import type { RectBox, TextBlock } from "@/lib/creative/text-layout";
import type { LayoutId } from "@/lib/creative/types";

export type ExpectedTextRegion = {
  name: "headline" | "supporting" | "cta";
  box: RectBox;
  fontSize: number;
  lineCount: number;
  lineHeight?: number;
  text: string;
};

export type ValidateRenderedArtworkParams = {
  finalBuffer: Buffer;
  /** Isolated text-overlay RGBA PNG (same dimensions as final canvas) for exact glyph verification. */
  textOverlayPng: Buffer;
  expectedWidth: number;
  expectedHeight: number;
  layoutId: LayoutId;
  hasProduct: boolean;
  hasBackgroundImage: boolean;
  factsCount: number;
  textRegions: ExpectedTextRegion[];
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Post-render pixel-level validation of composed artwork.
 * Catches missing/vanished text, collapsed missing-glyph tofu boxes,
 * unreadable text contrast, corrupt outputs, and blank-void compositions
 * BEFORE any artwork can be uploaded or marked Gate 2 Ready.
 */
export async function validateRenderedArtwork(
  params: ValidateRenderedArtworkParams
): Promise<LayoutValidationIssue[]> {
  const issues: LayoutValidationIssue[] = [];

  if (!params.finalBuffer || params.finalBuffer.length < 512) {
    issues.push({
      code: "output_corrupt",
      severity: "error",
      message: "Rendered artwork buffer is empty or unexpectedly small.",
    });
    return issues;
  }

  let finalMeta: Metadata;
  try {
    finalMeta = await sharp(params.finalBuffer).metadata();
  } catch (error) {
    issues.push({
      code: "output_corrupt",
      severity: "error",
      message: `Rendered artwork could not be decoded: ${error instanceof Error ? error.message : String(error)}`,
    });
    return issues;
  }

  if (
    finalMeta.width !== params.expectedWidth ||
    finalMeta.height !== params.expectedHeight
  ) {
    issues.push({
      code: "output_dimensions_mismatch",
      severity: "error",
      message: `Rendered artwork dimensions ${finalMeta.width}x${finalMeta.height} do not match expected ${params.expectedWidth}x${params.expectedHeight}.`,
    });
    return issues;
  }

  const [finalRaw, overlayRaw] = await Promise.all([
    sharp(params.finalBuffer)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(params.textOverlayPng)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const width = finalRaw.info.width;
  const height = finalRaw.info.height;
  const finalData = finalRaw.data;
  const overlayData = overlayRaw.data;

  if (
    overlayRaw.info.width !== width ||
    overlayRaw.info.height !== height
  ) {
    issues.push({
      code: "overlay_dimensions_mismatch",
      severity: "error",
      message: "Text overlay raster dimensions do not match final artwork canvas.",
    });
    return issues;
  }

  for (const region of params.textRegions) {
    const cleanLen = region.text.replace(/\s+/g, "").length;
    if (cleanLen === 0) continue;

    // Small padding accounts for descenders, ascenders, and contrast stroke.
    const padX = Math.max(8, Math.round(region.fontSize * 0.25));
    const padTop = Math.max(8, Math.round(region.fontSize * 0.3));
    const padBottom = Math.max(12, Math.round(region.fontSize * 0.45));

    const x0 = clamp(Math.floor(region.box.x - padX), 0, width - 1);
    const y0 = clamp(Math.floor(region.box.y - padTop), 0, height - 1);
    const x1 = clamp(Math.ceil(region.box.x + region.box.w + padX), x0 + 1, width);
    const y1 = clamp(Math.ceil(region.box.y + region.box.h + padBottom), y0 + 1, height);

    let inkPixels = 0;
    let strongInkPixels = 0;
    let minInkY = y1;
    let maxInkY = -1;
    let minInkX = x1;
    let maxInkX = -1;

    let textLumSum = 0;
    let textLumCount = 0;
    let bgLumSum = 0;
    let bgLumCount = 0;

    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const oIdx = (y * width + x) * 4;
        const alpha = overlayData[oIdx + 3];
        const fIdx = (y * width + x) * 3;
        const lum = luminance(finalData[fIdx], finalData[fIdx + 1], finalData[fIdx + 2]);

        if (alpha >= 80) {
          inkPixels += 1;
          if (y < minInkY) minInkY = y;
          if (y > maxInkY) maxInkY = y;
          if (x < minInkX) minInkX = x;
          if (x > maxInkX) maxInkX = x;
          if (alpha >= 180) {
            strongInkPixels += 1;
            textLumSum += lum;
            textLumCount += 1;
          }
        } else if (alpha <= 15) {
          bgLumSum += lum;
          bgLumCount += 1;
        }
      }
    }

    // Minimum expected ink scales with font size and character count.
    const minExpectedInk = Math.max(
      24,
      Math.round(cleanLen * region.fontSize * 0.5)
    );
    if (inkPixels < minExpectedInk || maxInkY < minInkY) {
      issues.push({
        code: "rendered_text_missing",
        severity: "error",
        message: `Rendered ${region.name} text is missing or unreadable (ink=${inkPixels}px, expected>=${minExpectedInk}px).`,
      });
      continue;
    }

    // Verify rendered glyph height matches expected font scale (catches tiny tofu collapse).
    const renderedSpanY = maxInkY - minInkY + 1;
    const expectedLineStep = region.fontSize * (region.lineHeight ?? 1.15);
    const expectedMinSpanY =
      region.lineCount <= 1
        ? Math.max(10, Math.round(region.fontSize * 0.45))
        : Math.max(
            14,
            Math.round(
              expectedLineStep * (region.lineCount - 1) + region.fontSize * 0.42
            )
          );

    if (renderedSpanY < expectedMinSpanY) {
      issues.push({
        code: "rendered_text_scale_invalid",
        severity: "error",
        message: `Rendered ${region.name} glyph height (${renderedSpanY}px) is below expected scale (${expectedMinSpanY}px for ${region.fontSize}px x ${region.lineCount} lines) — possible font failure or missing glyphs.`,
      });
    }

    // Verify rendered horizontal width isn't collapsed to a tiny stub.
    const renderedSpanX = maxInkX - minInkX + 1;
    const minExpectedSpanX = Math.max(
      12,
      Math.round(Math.min(cleanLen, 6) * region.fontSize * 0.28)
    );
    if (renderedSpanX < minExpectedSpanX) {
      issues.push({
        code: "rendered_text_scale_invalid",
        severity: "error",
        message: `Rendered ${region.name} width (${renderedSpanX}px) is collapsed below readable minimum (${minExpectedSpanX}px).`,
      });
    }

    // Verify luminance contrast between rendered glyphs and their immediate background.
    // For CTA buttons, the red pill sits in the overlay/background so compare inside the pill.
    if (textLumCount >= 16 && bgLumCount >= 32) {
      const meanTextLum = textLumSum / textLumCount;
      const meanBgLum = bgLumSum / bgLumCount;
      const contrastDelta = Math.abs(meanTextLum - meanBgLum);
      if (contrastDelta < 40) {
        issues.push({
          code: "rendered_text_low_contrast",
          severity: "error",
          message: `Rendered ${region.name} has insufficient contrast against its background (delta=${contrastDelta.toFixed(1)}, textLum=${meanTextLum.toFixed(0)}, bgLum=${meanBgLum.toFixed(0)}).`,
        });
      }
    }

    void strongInkPixels;
  }

  // Check for overwhelmingly flat/empty dark void when no product, no photo plate,
  // and no infographic facts exist on a non-typographic layout.
  if (
    !params.hasProduct &&
    !params.hasBackgroundImage &&
    params.factsCount === 0 &&
    params.layoutId !== "lifestyle_awareness" &&
    params.layoutId !== "seasonal_campaign"
  ) {
    // Downsample to 64x64 to measure canvas luminance uniformity quickly.
    const thumb = await sharp(params.finalBuffer)
      .resize(64, 64, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer();
    const lums: number[] = [];
    for (let i = 0; i < thumb.length; i += 3) {
      lums.push(luminance(thumb[i], thumb[i + 1], thumb[i + 2]));
    }
    lums.sort((a, b) => a - b);
    const median = lums[Math.floor(lums.length / 2)] ?? 0;
    const flatCount = lums.filter((v) => Math.abs(v - median) <= 14).length;
    const flatRatio = flatCount / Math.max(1, lums.length);
    if (flatRatio > 0.82) {
      issues.push({
        code: "empty_canvas_composition",
        severity: "error",
        message: `Rendered artwork is ${(flatRatio * 100).toFixed(0)}% flat empty background without a product hero, photographic plate, or infographic content.`,
      });
    }
  }

  return issues;
}

export function buildExpectedTextRegions(params: {
  headlineText: string;
  headlineBox: RectBox;
  headlineBlock: TextBlock;
  supportingText?: string | null;
  supportingBox?: RectBox | null;
  supportingBlock?: TextBlock | null;
  ctaLabel?: string | null;
  ctaBox?: RectBox | null;
  ctaFontSize?: number | null;
}): ExpectedTextRegion[] {
  const regions: ExpectedTextRegion[] = [
    {
      name: "headline",
      box: params.headlineBox,
      fontSize: params.headlineBlock.fontSize,
      lineCount: params.headlineBlock.lines.length,
      lineHeight: params.headlineBlock.lineHeight,
      text: params.headlineText,
    },
  ];
  if (params.supportingText && params.supportingBox && params.supportingBlock) {
    regions.push({
      name: "supporting",
      box: params.supportingBox,
      fontSize: params.supportingBlock.fontSize,
      lineCount: params.supportingBlock.lines.length,
      lineHeight: params.supportingBlock.lineHeight,
      text: params.supportingText,
    });
  }
  if (params.ctaLabel && params.ctaBox && params.ctaFontSize) {
    regions.push({
      name: "cta",
      box: params.ctaBox,
      fontSize: params.ctaFontSize,
      lineCount: 1,
      text: params.ctaLabel,
    });
  }
  return regions;
}
