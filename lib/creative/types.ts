export const PRODUCTION_MODES = [
  "template_based",
  "protected_product",
  "freeform_generation",
  "premium_reference",
] as const;

export type ProductionMode = (typeof PRODUCTION_MODES)[number];

export const CREATIVE_STYLES = [
  "premium_studio",
  "minimalist",
  "retail_promotion",
  "educational",
  "technical_highlight",
  "lifestyle",
  "seasonal",
  "customer_awareness",
  "product_range",
] as const;

export type CreativeStyle = (typeof CREATIVE_STYLES)[number];

export const LAYOUT_IDS = [
  "product_spotlight",
  "retail_promotion",
  "educational_graphic",
  "technical_highlight",
  "lifestyle_awareness",
  "seasonal_campaign",
] as const;

export type LayoutId = (typeof LAYOUT_IDS)[number];

export const ASPECT_RATIOS = ["1:1", "4:5", "9:16", "16:9"] as const;

export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export type AspectDimensions = {
  ratio: AspectRatio;
  width: number;
  height: number;
};

export const ASPECT_DIMENSIONS: Record<AspectRatio, AspectDimensions> = {
  "1:1": { ratio: "1:1", width: 1080, height: 1080 },
  "4:5": { ratio: "4:5", width: 1080, height: 1350 },
  "9:16": { ratio: "9:16", width: 1080, height: 1920 },
  "16:9": { ratio: "16:9", width: 1920, height: 1080 },
};

export type CompositionMediaProvider =
  | "template-composition"
  | "protected-composition";

export type StillMediaProvider =
  | CompositionMediaProvider
  | "flux-schnell"
  | "flux-kontext"
  | "flux"
  | "cloudflare-flux-schnell"
  | "template-fallback";

export type BrandPalette = {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  textOnDark: string;
  textOnLight: string;
};

export type CompositionText = {
  headline: string;
  supportingText?: string | null;
  callToAction?: string | null;
};

export type ProductCompositeInput = {
  buffer: Buffer;
  mimeType?: string | null;
  hasTransparency?: boolean | null;
  sku?: string | null;
  name?: string | null;
};

export type CompositionRect = { x: number; y: number; w: number; h: number };

/**
 * Optional geometry/typography overrides from CreativeDocument.
 * Campaign production never supplies this; the default layout engine remains unchanged.
 */
export type CompositionDocumentOverrides = {
  logo?: CompositionRect | null;
  product?: CompositionRect | null;
  headline?: CompositionRect | null;
  supporting?: CompositionRect | null;
  cta?: CompositionRect | null;
  factPanel?: CompositionRect | null;
  headlineFontSize?: number;
  supportingFontSize?: number;
  ctaFontSize?: number;
  hideLogo?: boolean;
  hideProduct?: boolean;
  hideHeadline?: boolean;
  hideSupporting?: boolean;
  hideCta?: boolean;
  hideFacts?: boolean;
};

export type CompositionRequest = {
  layoutId: LayoutId;
  aspectRatio: AspectRatio;
  brand: BrandPalette;
  logoBuffer?: Buffer | null;
  companyName: string;
  text: CompositionText;
  product?: ProductCompositeInput | null;
  /** Seed for deterministic layout variation (0–1). */
  variationSeed?: number;
  seasonalAccent?: string | null;
  /** CreativeDocument layer geometry. Ignored by existing campaign callers. */
  documentOverrides?: CompositionDocumentOverrides | null;
};

export type CompositionResult = {
  buffer: Buffer;
  width: number;
  height: number;
  layoutId: LayoutId;
  aspectRatio: AspectRatio;
  productionMode: Extract<
    ProductionMode,
    "template_based" | "protected_product"
  >;
  mediaProvider: CompositionMediaProvider;
};
