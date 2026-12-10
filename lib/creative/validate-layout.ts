import {
  containsInternalCopy,
  type DesignTokens,
} from "@/lib/creative/design-tokens";
import type { LayoutGeometry } from "@/lib/creative/layouts";
import {
  rectInsideCanvas,
  rectsOverlap,
  type RectBox,
  type TextBlock,
} from "@/lib/creative/text-layout";

export type LayoutValidationIssue = {
  code: string;
  message: string;
  severity: "warning" | "error";
};

export type MeasuredPlacement = {
  logo?: RectBox | null;
  product?: RectBox | null;
  headline?: RectBox | null;
  supporting?: RectBox | null;
  cta?: RectBox | null;
  facts?: RectBox | null;
};

export function validateCompositionLayout(params: {
  geometry: LayoutGeometry;
  tokens: DesignTokens;
  placements: MeasuredPlacement;
  headlineText: string;
  supportingText?: string | null;
  callToAction?: string | null;
  facts?: string[];
  headlineBlock?: TextBlock | null;
  supportingBlock?: TextBlock | null;
  productScaleRatio?: number | null;
  paddingRatio?: number | null;
  hasLogo: boolean;
  ctaTextWidth?: number | null;
  ctaFontSize?: number | null;
  headlineWordCount?: number | null;
}): LayoutValidationIssue[] {
  const issues: LayoutValidationIssue[] = [];
  const { width, height } = params.geometry.canvas;
  const p = params.placements;

  const checkInside = (name: string, box?: RectBox | null) => {
    if (!box) return;
    if (!rectInsideCanvas(box, width, height, 2)) {
      issues.push({
        code: "out_of_bounds",
        severity: "error",
        message: `${name} extends outside the canvas.`,
      });
    }
  };

  checkInside("logo", p.logo);
  checkInside("product", p.product);
  checkInside("headline", p.headline);
  checkInside("supporting", p.supporting);
  checkInside("facts", p.facts);
  checkInside("cta", p.cta);

  if (p.product && p.headline && rectsOverlap(p.product, p.headline, 8)) {
    issues.push({
      code: "product_text_collision",
      severity: "error",
      message: "Product and headline overlap.",
    });
  }
  if (p.product && p.supporting && rectsOverlap(p.product, p.supporting, 8)) {
    issues.push({
      code: "product_text_collision",
      severity: "error",
      message: "Product and supporting copy overlap.",
    });
  }
  if (p.product && p.facts && rectsOverlap(p.product, p.facts, 6)) {
    issues.push({
      code: "product_text_collision",
      severity: "error",
      message: "Product and feature list overlap.",
    });
  }
  if (p.product && p.cta && rectsOverlap(p.product, p.cta, 6)) {
    issues.push({
      code: "cta_overlap",
      severity: "error",
      message: "Product and CTA overlap.",
    });
  }
  if (p.headline && p.supporting && rectsOverlap(p.headline, p.supporting, 4)) {
    issues.push({
      code: "text_collision",
      severity: "error",
      message: "Headline and supporting copy overlap.",
    });
  }
  if (p.supporting && p.facts && rectsOverlap(p.supporting, p.facts, 4)) {
    issues.push({
      code: "text_collision",
      severity: "error",
      message: "Supporting copy and feature list overlap.",
    });
  }
  if (p.facts && p.cta && rectsOverlap(p.facts, p.cta, 4)) {
    issues.push({
      code: "cta_overlap",
      severity: "error",
      message: "Feature list and CTA overlap.",
    });
  }
  if (p.supporting && p.cta && rectsOverlap(p.supporting, p.cta, 4)) {
    issues.push({
      code: "cta_overlap",
      severity: "error",
      message: "Supporting copy and CTA overlap.",
    });
  }
  if (p.headline && p.cta && rectsOverlap(p.headline, p.cta, 4)) {
    issues.push({
      code: "cta_overlap",
      severity: "error",
      message: "Headline and CTA overlap.",
    });
  }
  if (p.logo && p.headline && rectsOverlap(p.logo, p.headline, params.tokens.logoClearSpace)) {
    issues.push({
      code: "logo_clear_space",
      severity: "warning",
      message: "Headline invades logo clear space.",
    });
  }

  if (
    params.headlineBlock &&
    params.headlineBlock.fontSize < params.tokens.minHeadlineSize
  ) {
    issues.push({
      code: "min_font",
      severity: "error",
      message: `Headline font ${params.headlineBlock.fontSize}px below readable minimum ${params.tokens.minHeadlineSize}px.`,
    });
  }
  if (
    params.headlineBlock?.truncated ||
    /…|\.\.\.$/.test(params.headlineText.trim())
  ) {
    issues.push({
      code: "headline_truncated",
      severity: "error",
      message:
        "Approved artwork headline cannot fit at a readable size — flag for revision instead of truncating with ellipses.",
    });
  }
  if (
    params.supportingBlock &&
    params.supportingBlock.fontSize < params.tokens.minSupportingSize
  ) {
    issues.push({
      code: "min_font",
      severity: "error",
      message: `Supporting font ${params.supportingBlock.fontSize}px below readable minimum ${params.tokens.minSupportingSize}px.`,
    });
  }
  if (
    p.cta &&
    params.ctaTextWidth != null &&
    params.ctaTextWidth > p.cta.w - 8
  ) {
    issues.push({
      code: "cta_text_overflow",
      severity: "error",
      message: "CTA label exceeds button width.",
    });
  }
  if (
    params.ctaFontSize != null &&
    params.ctaFontSize < Math.max(14, params.tokens.minSupportingSize)
  ) {
    issues.push({
      code: "min_font",
      severity: "error",
      message: `CTA font ${params.ctaFontSize}px below readable minimum.`,
    });
  }
  if (params.headlineWordCount != null && params.headlineWordCount > 14) {
    issues.push({
      code: "headline_too_long",
      severity: "warning",
      message: `Headline has ${params.headlineWordCount} words; prefer 4–10 for artwork.`,
    });
  }
  if (
    params.supportingText &&
    params.supportingText.length > 140 &&
    params.geometry.layoutId !== "educational_graphic"
  ) {
    issues.push({
      code: "supporting_too_long",
      severity: "warning",
      message: "Artwork supporting copy is long; prefer caption for detail.",
    });
  }

  // productScaleRatio is max(productW/canvasW, productH/canvasH).
  // For split layouts, ~0.35–0.55 of the full canvas is a healthy hero.
  if (
    params.productScaleRatio != null &&
    params.geometry.product &&
    (params.productScaleRatio < 0.3 || params.productScaleRatio > 0.75)
  ) {
    issues.push({
      code: "product_scale",
      severity: "warning",
      message: `Product scale ratio ${params.productScaleRatio.toFixed(2)} outside preferred hero range.`,
    });
  }

  if (params.paddingRatio != null && params.paddingRatio > 0.55) {
    issues.push({
      code: "excessive_padding",
      severity: "warning",
      message: "Source product image still contains substantial empty padding after trim.",
    });
  }

  if (!params.hasLogo) {
    issues.push({
      code: "missing_logo",
      severity: "warning",
      message: "Official logo asset missing; wordmark fallback may be used.",
    });
  }

  for (const text of [
    params.headlineText,
    params.supportingText,
    params.callToAction,
    ...(params.facts ?? []),
  ]) {
    if (containsInternalCopy(text)) {
      issues.push({
        code: "internal_copy",
        severity: "error",
        message: `Internal metadata leaked into public copy: "${String(text).slice(0, 80)}"`,
      });
    }
  }

  // Sparse composition: large canvas with almost no anchored content.
  // Typography-led layouts can be intentionally open; treat as warning unless
  // a product-hero layout is missing its product entirely.
  const occupied = [p.logo, p.product, p.headline, p.supporting, p.cta, p.facts]
    .filter((box): box is RectBox => Boolean(box))
    .reduce((sum, box) => sum + box.w * box.h, 0);
  const occupancy = occupied / Math.max(1, width * height);
  if (
    occupancy > 0 &&
    occupancy < 0.12 &&
    !p.product &&
    params.geometry.layoutId !== "lifestyle_awareness"
  ) {
    const productHeroMissing =
      params.geometry.layoutId === "product_spotlight" ||
      params.geometry.layoutId === "technical_highlight";
    issues.push({
      code: "sparse_composition",
      severity: productHeroMissing ? "error" : "warning",
      message: `Composition fills only ${(occupancy * 100).toFixed(1)}% of the canvas without a product hero.`,
    });
  }

  return issues;
}
