import { composeAdvertisement, type ComposeAdvertisementResult } from "@/lib/creative/compose";
import { fetchImageBuffer, fetchLogoBuffer } from "@/lib/creative/brand-palette";
import { assertCreativeAssetRetrievable } from "@/lib/creative/document/asset-url";
import type { BackgroundStyleId } from "@/lib/creative/backgrounds";
import { hashCompositionSeed } from "@/lib/creative/document/ids";
import { documentToCompositionOverrides } from "@/lib/creative/document/overrides";
import {
  layerByType,
  type CreativeDocument,
} from "@/lib/creative/document/schema";
import { assertRenderableCreativeDocument } from "@/lib/creative/document/validate";

export type RenderCreativeDocumentAssets = {
  logoBuffer?: Buffer | null;
  backgroundBuffer?: Buffer | null;
  productBuffer?: Buffer | null;
  productEligible?: boolean;
};

export type RenderCreativeDocumentResult = ComposeAdvertisementResult & {
  document: CreativeDocument;
};

async function loadOptional(url: string | null | undefined): Promise<Buffer | null> {
  if (!url) return null;
  assertCreativeAssetRetrievable(url);
  try {
    return await fetchImageBuffer(url);
  } catch {
    return null;
  }
}

function isBackgroundStyle(value: string | null | undefined): value is BackgroundStyleId {
  return (
    value === "premium_studio" ||
    value === "dark_industrial" ||
    value === "clean_light_studio" ||
    value === "spotlight" ||
    value === "abstract_energy" ||
    value === "product_podium" ||
    value === "minimal_editorial" ||
    value === "seasonal_holiday" ||
    value === "brand_awareness_typo" ||
    value === "edu_infographic" ||
    value === "warm_retail" ||
    value === "fleet_b2b_grid"
  );
}

export async function renderCreativeDocument(params: {
  document: CreativeDocument;
  assets?: RenderCreativeDocumentAssets;
}): Promise<RenderCreativeDocumentResult> {
  const document = assertRenderableCreativeDocument(params.document, {
    requireConfirmedProduct: params.document.productionMode === "protected_product",
    productEligible: params.assets?.productEligible,
  });

  const background = layerByType(document, "background");
  const product = layerByType(document, "product");
  const logo = layerByType(document, "logo");
  const logoBuffer =
    params.assets?.logoBuffer ??
    (logo?.visible === false
      ? null
      : await (async () => {
          const logoUrl = logo?.payload.assetRef ?? document.assets.logoUrl ?? null;
          assertCreativeAssetRetrievable(logoUrl);
          return fetchLogoBuffer(logoUrl);
        })());

  let backgroundBuffer = params.assets?.backgroundBuffer ?? null;
  const backgroundSource = background?.payload.source ?? "programmatic";

  if (!backgroundBuffer && backgroundSource === "photographic_plate") {
    backgroundBuffer = await loadOptional(
      background?.payload.assetRef ?? document.assets.backgroundPlateUrl
    );
    if (!backgroundBuffer) {
      throw new Error(
        "CreativeDocument requires the stored photographic background plate, and it could not be loaded."
      );
    }
  }

  // Reconstructed JPEGs already contain logo, product and copy. Using them as a
  // plate would double-composite those layers. Keep the original URL for
  // comparison, and render reconstructed drafts through the branded compositor.
  if (!backgroundBuffer && backgroundSource === "reconstructed_jpeg") {
    backgroundBuffer = null;
  }

  let productBuffer = params.assets?.productBuffer ?? null;
  if (!productBuffer && product?.type === "product" && product.visible) {
    productBuffer = await loadOptional(product.payload.assetRef);
  }

  if (document.productionMode === "protected_product" && !productBuffer) {
    throw new Error(
      "Protected product CreativeDocument is missing an authentic product photograph buffer."
    );
  }

  const composed = await composeAdvertisement({
    layoutId: document.layoutId,
    aspectRatio: document.aspectRatio,
    brand: {
      primary: document.brandTokens.primary,
      secondary: document.brandTokens.secondary,
      accent: document.brandTokens.accent,
      background: document.brandTokens.background,
      textOnDark: document.brandTokens.textOnDark,
      textOnLight: document.brandTokens.textOnLight,
    },
    logoBuffer,
    companyName: document.brandTokens.companyName,
    text: {
      headline: document.copy.headline,
      supportingText: document.copy.supportingText,
      callToAction: document.copy.callToAction,
    },
    product:
      productBuffer && product?.type === "product" && product.visible
        ? {
            buffer: productBuffer,
            mimeType: product.payload.mimeType,
            hasTransparency: product.payload.hasTransparency,
            sku: product.payload.sku,
            name: product.payload.name,
          }
        : null,
    variationSeed: hashCompositionSeed(
      `${document.postId ?? document.id}${document.layoutId}`
    ),
    seasonalAccent:
      document.creativeStyle === "seasonal" ? document.brandTokens.accent : null,
    facts: document.copy.verifiedProductFacts,
    backgroundImageBuffer: backgroundBuffer,
    backgroundOverride:
      !backgroundBuffer && isBackgroundStyle(background?.payload.backgroundStyle)
        ? background.payload.backgroundStyle
        : undefined,
    documentOverrides: documentToCompositionOverrides(document),
  });

  return {
    ...composed,
    document: {
      ...document,
      validation: {
        lastRenderedAt: new Date().toISOString(),
        passed: composed.warnings.every((issue) => issue.severity !== "error"),
        issues: composed.warnings,
      },
    },
  };
}
