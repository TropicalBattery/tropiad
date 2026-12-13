import { brandPaletteFromConfig } from "@/lib/creative/brand-palette";
import { designTokensFor } from "@/lib/creative/design-tokens";
import { resolveLayoutGeometry } from "@/lib/creative/layouts";
import type { BrandConfig } from "@/lib/supabase/types";
import {
  ASPECT_DIMENSIONS,
  type AspectRatio,
  type LayoutId,
  type ProductionMode,
} from "@/lib/creative/types";
import {
  CREATIVE_DOCUMENT_SCHEMA_VERSION,
  assertCreativeDocument,
  type CreativeDocument,
  type CreativeLayer,
  type CreativeRect,
} from "@/lib/creative/document/schema";
import {
  creativeDocumentIdFromSeed,
  hashCompositionSeed,
  stableLayerId,
} from "@/lib/creative/document/ids";

function hexOr(value: string | null | undefined, fallback: string): string {
  const raw = (value ?? "").trim();
  return /^#([0-9a-fA-F]{6})$/.test(raw) ? raw : fallback;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function buildCreativeDocumentFromLayout(params: {
  documentId?: string;
  companyId: string;
  postId?: string | null;
  brandConfig: BrandConfig;
  companyName: string;
  layoutId: LayoutId;
  aspectRatio: AspectRatio;
  productionMode: ProductionMode;
  creativeStyle?: string | null;
  headline: string;
  supportingText?: string | null;
  callToAction?: string | null;
  verifiedProductFacts?: string[];
  logoUrl?: string | null;
  backgroundPlateUrl?: string | null;
  backgroundStyle?: string | null;
  originalArtworkUrl?: string | null;
  product?: {
    id: string;
    sku?: string | null;
    name?: string | null;
    url: string;
    mimeType?: string | null;
    hasTransparency?: boolean | null;
  } | null;
  source: CreativeDocument["provenance"]["source"];
  importedFromPostId?: string | null;
  fidelity?: CreativeDocument["provenance"]["fidelity"];
  notes?: string[];
  createdBy?: string | null;
  variationSeedKey?: string;
  placements?: {
    logo?: CreativeRect | null;
    product?: CreativeRect | null;
    headline?: CreativeRect | null;
    supporting?: CreativeRect | null;
    cta?: CreativeRect | null;
    facts?: CreativeRect | null;
  };
  typography?: {
    headlineFontSize?: number;
    supportingFontSize?: number | null;
    ctaFontSize?: number | null;
  };
}): CreativeDocument {
  const palette = brandPaletteFromConfig(params.brandConfig);
  const tokens = designTokensFor(params.aspectRatio);
  const canvas = ASPECT_DIMENSIONS[params.aspectRatio];
  const documentId =
    params.documentId ??
    creativeDocumentIdFromSeed(
      `${params.companyId}:${params.postId ?? "manual"}:${params.headline}:${params.layoutId}`
    );
  const geometry = resolveLayoutGeometry({
    layoutId: params.layoutId,
    aspectRatio: params.aspectRatio,
    variationSeed: hashCompositionSeed(
      params.variationSeedKey ?? `${params.postId ?? documentId}${params.layoutId}`
    ),
    hasProduct: Boolean(params.product),
    hasPhotographicBackground: Boolean(params.backgroundPlateUrl),
  });
  const createdAt = nowIso();
  const textColor = geometry.textOnLight ? palette.textOnLight : palette.textOnDark;
  const layers: CreativeLayer[] = [];

  layers.push({
    id: stableLayerId(documentId, "background"),
    type: "background",
    name: "Background",
    visible: true,
    locked: true,
    zIndex: 0,
    box: { x: 0, y: 0, w: canvas.width, h: canvas.height },
    opacity: 1,
    payload: {
      source: params.backgroundPlateUrl
        ? "photographic_plate"
        : params.originalArtworkUrl && params.fidelity === "reconstructed"
          ? "reconstructed_jpeg"
          : "programmatic",
      backgroundStyle: params.backgroundStyle ?? geometry.backgroundStyle,
      assetRef: params.backgroundPlateUrl ?? params.originalArtworkUrl ?? null,
      fit: "cover",
    },
  });

  layers.push({
    id: stableLayerId(documentId, "logo"),
    type: "logo",
    name: "Official logo",
    visible: true,
    locked: true,
    zIndex: 20,
    box: params.placements?.logo ?? geometry.logo,
    opacity: 1,
    payload: {
      assetRef: params.logoUrl ?? null,
      fallbackWordmark: params.companyName,
    },
  });

  if (params.product) {
    layers.push({
      id: stableLayerId(documentId, "product"),
      type: "product",
      name: "Product photograph",
      visible: true,
      locked: false,
      zIndex: 10,
      box: params.placements?.product ?? geometry.product ?? {
        x: tokens.safeLeft,
        y: Math.round(canvas.height * 0.22),
        w: Math.round(canvas.width * 0.5),
        h: Math.round(canvas.height * 0.5),
      },
      opacity: 1,
      payload: {
        productPhotoId: params.product.id,
        sku: params.product.sku ?? null,
        name: params.product.name ?? null,
        assetRef: params.product.url,
        mimeType: params.product.mimeType ?? null,
        hasTransparency: params.product.hasTransparency ?? null,
      },
    });
  }

  layers.push({
    id: stableLayerId(documentId, "headline"),
    type: "headline",
    name: "Headline",
    visible: true,
    locked: false,
    zIndex: 30,
    box: params.placements?.headline ?? geometry.headline,
    opacity: 1,
    payload: {
      text: params.headline,
      typography: {
        fontFamily: "Roboto",
        fontWeight: 800,
        fontSize: params.typography?.headlineFontSize ?? tokens.headlineSize,
        minFontSize: tokens.minHeadlineSize,
        lineHeight: tokens.headlineLineHeight,
        align: "start",
        color: hexOr(textColor, "#FFFFFF"),
      },
    },
  });

  if (params.supportingText?.trim()) {
    layers.push({
      id: stableLayerId(documentId, "supporting"),
      type: "supporting",
      name: "Supporting text",
      visible: true,
      locked: false,
      zIndex: 31,
      box: params.placements?.supporting ?? geometry.supporting ?? geometry.headline,
      opacity: 1,
      payload: {
        text: params.supportingText.trim(),
        typography: {
          fontFamily: "Roboto",
          fontWeight: 500,
          fontSize: params.typography?.supportingFontSize ?? tokens.supportingSize,
          minFontSize: tokens.minSupportingSize,
          lineHeight: tokens.supportingLineHeight,
          align: "start",
          color: hexOr(textColor, "#FFFFFF"),
        },
      },
    });
  }

  if (params.callToAction?.trim() && (params.placements?.cta || geometry.cta)) {
    layers.push({
      id: stableLayerId(documentId, "cta"),
      type: "cta",
      name: "Call to action",
      visible: true,
      locked: false,
      zIndex: 40,
      box: params.placements?.cta ?? geometry.cta!,
      opacity: 1,
      payload: {
        text: params.callToAction.trim(),
        typography: {
          fontFamily: "Roboto",
          fontWeight: 700,
          fontSize: params.typography?.ctaFontSize ?? tokens.ctaSize,
          minFontSize: tokens.minCtaSize,
          lineHeight: 1.1,
          align: "middle",
          color: "#FFFFFF",
        },
      },
    });
  }

  const facts = (params.verifiedProductFacts ?? []).filter((f) => f.trim());
  const factsBox = params.placements?.facts ?? geometry.factPanel;
  if (facts.length > 0 && factsBox) {
    layers.push({
      id: stableLayerId(documentId, "facts"),
      type: "facts",
      name: "Verified product facts",
      visible: true,
      locked: false,
      zIndex: 32,
      box: factsBox,
      opacity: 1,
      payload: {
        facts,
        verified: true,
        typography: {
          fontFamily: "Roboto",
          fontWeight: 500,
          fontSize: tokens.factSize,
          minFontSize: tokens.minSupportingSize,
          lineHeight: 1.2,
          align: "start",
          color: hexOr(textColor, "#FFFFFF"),
        },
      },
    });
  }

  if (params.layoutId === "educational_graphic") {
    layers.push({
      id: stableLayerId(documentId, "icon", 0),
      type: "icon",
      name: "Topic icon",
      visible: true,
      locked: true,
      zIndex: 25,
      box: {
        x: tokens.safeLeft,
        y: Math.round(canvas.height * 0.46),
        w: 48,
        h: 48,
      },
      opacity: 1,
      payload: { kind: "bolt", topic: "battery_health" },
    });
  }

  if (params.callToAction?.trim()) {
    layers.push({
      id: stableLayerId(documentId, "shape", 0),
      type: "shape",
      name: "CTA pill",
      visible: true,
      locked: true,
      zIndex: 39,
      box: params.placements?.cta ?? geometry.cta ?? geometry.headline,
      opacity: 1,
      payload: { kind: "cta_pill", fill: hexOr(palette.primary, "#E32726") },
    });
  }

  return assertCreativeDocument({
    schemaVersion: CREATIVE_DOCUMENT_SCHEMA_VERSION,
    id: documentId,
    companyId: params.companyId,
    postId: params.postId ?? null,
    kind: "still",
    status: "draft",
    revision: 1,
    aspectRatio: params.aspectRatio,
    canvas: { width: canvas.width, height: canvas.height },
    layoutId: params.layoutId,
    productionMode: params.productionMode,
    creativeStyle: params.creativeStyle ?? null,
    brandTokens: {
      primary: hexOr(palette.primary, "#E32726"),
      secondary: hexOr(palette.secondary, "#212222"),
      accent: hexOr(palette.accent, "#0047BA"),
      background: hexOr(palette.background, "#0F1115"),
      textOnDark: hexOr(palette.textOnDark, "#FFFFFF"),
      textOnLight: hexOr(palette.textOnLight, "#111111"),
      companyName: params.companyName,
    },
    assets: {
      logoUrl: params.logoUrl ?? null,
      backgroundPlateUrl: params.backgroundPlateUrl ?? null,
      productPhotoId: params.product?.id ?? null,
      productPhotoUrl: params.product?.url ?? null,
      originalArtworkUrl: params.originalArtworkUrl ?? null,
    },
    provenance: {
      source: params.source,
      importedFromPostId: params.importedFromPostId ?? null,
      fidelity: params.fidelity ?? null,
      notes: params.notes ?? [],
      createdBy: params.createdBy ?? null,
      createdAt,
      updatedAt: createdAt,
    },
    copy: {
      headline: params.headline,
      supportingText: params.supportingText ?? null,
      callToAction: params.callToAction ?? null,
      verifiedProductFacts: facts,
    },
    layers,
    validation: { issues: [] },
  });
}
