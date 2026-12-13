import { verifyGlyphCoverage } from "@/lib/creative/fonts";
import { designTokensFor } from "@/lib/creative/design-tokens";
import { rectInsideCanvas, rectsOverlap } from "@/lib/creative/geometry";
import { ASPECT_DIMENSIONS } from "@/lib/creative/types";
import {
  assertCreativeDocument,
  layerByType,
  type CreativeDocument,
} from "@/lib/creative/document/schema";

export type CreativeDocumentIssue = {
  code: string;
  severity: "warning" | "error";
  message: string;
  layerId?: string;
};

export function validateCreativeDocument(
  input: unknown,
  options?: {
    requireConfirmedProduct?: boolean;
    productEligible?: boolean;
  }
): { document: CreativeDocument; issues: CreativeDocumentIssue[] } {
  const document = assertCreativeDocument(input);
  const issues: CreativeDocumentIssue[] = [];
  const tokens = designTokensFor(document.aspectRatio);
  const expected = ASPECT_DIMENSIONS[document.aspectRatio];
  const { width, height } = document.canvas;

  if (width !== expected.width || height !== expected.height) {
    issues.push({
      code: "canvas_mismatch",
      severity: "error",
      message: "Canvas dimensions do not match the declared aspect ratio.",
    });
  }

  const ids = new Set<string>();
  for (const layer of document.layers) {
    if (ids.has(layer.id)) {
      issues.push({
        code: "duplicate_layer_id",
        severity: "error",
        message: `Duplicate layer id ${layer.id}.`,
      });
    }
    ids.add(layer.id);
    if (!rectInsideCanvas(layer.box, width, height, 0)) {
      issues.push({
        code: "out_of_bounds",
        severity: "error",
        message: `${layer.name} extends outside the canvas.`,
        layerId: layer.id,
      });
    }
  }

  const headline = layerByType(document, "headline");
  if (!headline || headline.type !== "headline" || !headline.payload.text.trim()) {
    issues.push({
      code: "headline_missing",
      severity: "error",
      message: "A visible headline layer is required.",
      layerId: headline?.id,
    });
  } else {
    if (headline.payload.typography.fontSize < tokens.minHeadlineSize) {
      issues.push({
        code: "min_font",
        severity: "error",
        message: `Headline font ${headline.payload.typography.fontSize}px below readable minimum ${tokens.minHeadlineSize}px.`,
        layerId: headline.id,
      });
    }
    if (/…|\.\.\.$/.test(headline.payload.text.trim())) {
      issues.push({
        code: "headline_truncated",
        severity: "error",
        message:
          "Approved artwork headline cannot fit at a readable size — flag for revision instead of truncating with ellipses.",
        layerId: headline.id,
      });
    }
    const coverage = verifyGlyphCoverage(headline.payload.text, 800);
    if (!coverage.ok) {
      issues.push({
        code: "glyph_coverage",
        severity: "error",
        message: `Headline is missing bundled Roboto glyphs: ${coverage.missingChars.join(", ")}`,
        layerId: headline.id,
      });
    }
  }

  const product = layerByType(document, "product");
  if (document.productionMode === "protected_product") {
    if (!product || product.type !== "product") {
      issues.push({
        code: "product_required",
        severity: "error",
        message: "Protected product advertisements require an authentic product photograph layer.",
        layerId: product?.id,
      });
    }
    if (options?.requireConfirmedProduct && options.productEligible === false) {
      issues.push({
        code: "product_ineligible",
        severity: "error",
        message: "Product photograph must be confirmed and active before rendering.",
        layerId: product?.id,
      });
    }
  }

  if (
    document.productionMode === "freeform_generation" &&
    !document.assets.backgroundPlateUrl &&
    layerByType(document, "background")?.payload.source !== "reconstructed_jpeg"
  ) {
    issues.push({
      code: "background_required",
      severity: "error",
      message: "Photographic advertisements require a stored background plate or reconstructed artwork.",
      layerId: layerByType(document, "background")?.id,
    });
  }

  const supporting = layerByType(document, "supporting");
  const cta = layerByType(document, "cta");
  const facts = layerByType(document, "facts");
  if (supporting && supporting.type === "supporting") {
    if (supporting.payload.typography.fontSize < tokens.minSupportingSize) {
      issues.push({
        code: "min_font",
        severity: "error",
        message: `Supporting font ${supporting.payload.typography.fontSize}px below readable minimum ${tokens.minSupportingSize}px.`,
        layerId: supporting.id,
      });
    }
    const coverage = verifyGlyphCoverage(supporting.payload.text, 500);
    if (!coverage.ok) {
      issues.push({
        code: "glyph_coverage",
        severity: "error",
        message: `Supporting text is missing bundled Roboto glyphs: ${coverage.missingChars.join(", ")}`,
        layerId: supporting.id,
      });
    }
  }
  if (cta && cta.type === "cta") {
    const coverage = verifyGlyphCoverage(cta.payload.text, 700);
    if (!coverage.ok) {
      issues.push({
        code: "glyph_coverage",
        severity: "error",
        message: `CTA is missing bundled Roboto glyphs: ${coverage.missingChars.join(", ")}`,
        layerId: cta.id,
      });
    }
  }
  if (facts && facts.type === "facts") {
    if (!facts.payload.verified) {
      issues.push({
        code: "unverified_facts",
        severity: "error",
        message: "Product facts must be marked verified before rendering.",
        layerId: facts.id,
      });
    }
    for (const fact of facts.payload.facts) {
      const coverage = verifyGlyphCoverage(fact, 500);
      if (!coverage.ok) {
        issues.push({
          code: "glyph_coverage",
          severity: "error",
          message: `Verified fact is missing bundled Roboto glyphs: ${coverage.missingChars.join(", ")}`,
          layerId: facts.id,
        });
      }
    }
  }
  if (headline && product && product.visible && rectsOverlap(headline.box, product.box, 8)) {
    issues.push({
      code: "product_text_collision",
      severity: "error",
      message: "Product and headline overlap.",
      layerId: product.id,
    });
  }
  if (headline && supporting && supporting.visible && rectsOverlap(headline.box, supporting.box, 4)) {
    issues.push({
      code: "text_collision",
      severity: "warning",
      message: "Headline and supporting boxes overlap; renderer will restack copy if needed.",
      layerId: headline.id,
    });
  }
  if (cta && product && product.visible && cta.visible && rectsOverlap(cta.box, product.box, 6)) {
    issues.push({
      code: "cta_overlap",
      severity: "error",
      message: "Product and CTA overlap.",
      layerId: cta.id,
    });
  }

  const logo = layerByType(document, "logo");
  if (!logo) {
    issues.push({
      code: "logo_missing",
      severity: "error",
      message: "Official logo layer is required for branded artwork.",
      layerId: undefined,
    });
  }

  return { document, issues };
}

export function assertRenderableCreativeDocument(
  input: unknown,
  options?: {
    requireConfirmedProduct?: boolean;
    productEligible?: boolean;
  }
): CreativeDocument {
  const { document, issues } = validateCreativeDocument(input, options);
  const blocking = issues.filter((issue) => issue.severity === "error");
  if (blocking.length > 0) {
    throw new Error(
      `CreativeDocument failed validation: ${blocking.map((b) => b.message).join("; ")}`
    );
  }
  return document;
}
