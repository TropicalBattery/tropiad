import { composeAdvertisement } from "@/lib/creative/compose";
import type { CarouselSlideBrief } from "@/lib/creative/carousel/types";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import type {
  AspectRatio,
  BrandPalette,
  LayoutId,
} from "@/lib/creative/types";

export type ComposeCarouselSlideParams = {
  slide: CarouselSlideBrief;
  brandName?: string;
  brand?: BrandPalette;
  logoBuffer?: Buffer | null;
  productImageBuffer?: Buffer | null;
  productHasTransparency?: boolean;
  layoutId?: LayoutId;
  aspectRatio?: AspectRatio;
  seasonalAccent?: string | null;
  /** Optional AI/lifestyle plate composited under typography (product still Sharp-composited). */
  backgroundImageBuffer?: Buffer | null;
};

/**
 * Compose a branded carousel slide via the Phase 2 advertisement compositor.
 * Strips internal UAT markers from all customer-facing text before render.
 */
export async function composeCarouselSlide(
  params: ComposeCarouselSlideParams
): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  warnings: string[];
}> {
  const brandName = params.brandName ?? "Tropical Battery";
  const brand: BrandPalette = params.brand ?? {
    primary: "#C8102E",
    secondary: "#111111",
    accent: "#F5C542",
    background: "#1A0A0A",
    textOnDark: "#FFFFFF",
    textOnLight: "#111111",
  };

  const headline =
    stripInternalUatMarkers(params.slide.headline) || brandName;
  const supporting = stripInternalUatMarkers(params.slide.supportingText);
  const cta =
    params.slide.role === "cta"
      ? stripInternalUatMarkers(params.slide.ctaText) || "Find a branch"
      : null;

  const layoutId: LayoutId =
    params.layoutId ??
    (params.slide.role === "cta"
      ? "retail_promotion"
      : params.productImageBuffer
        ? "product_spotlight"
        : "seasonal_campaign");

  const aspectRatio: AspectRatio = params.aspectRatio ?? "1:1";

  const composed = await composeAdvertisement({
    layoutId,
    aspectRatio,
    brand,
    logoBuffer: params.logoBuffer ?? null,
    companyName: brandName,
    text: {
      headline,
      supportingText: supporting || null,
      callToAction: cta,
    },
    product: params.productImageBuffer
      ? {
          buffer: params.productImageBuffer,
          hasTransparency: params.productHasTransparency ?? true,
          mimeType: "image/png",
        }
      : null,
    backgroundImageBuffer: params.backgroundImageBuffer ?? null,
    backgroundOverride: params.backgroundImageBuffer
      ? undefined
      : params.slide.role === "intro" || params.slide.role === "cta"
        ? "seasonal_holiday"
        : undefined,
    variationSeed: (params.slide.index + 1) / 10,
    seasonalAccent: params.seasonalAccent ?? brand.accent,
  });

  const hardErrors = composed.warnings
    .filter((w) => w.severity === "error")
    .map((w) => w.message);

  return {
    buffer: composed.buffer,
    width: composed.width,
    height: composed.height,
    warnings: hardErrors,
  };
}
