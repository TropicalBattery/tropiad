import type { BrandConfig, ProductPhoto } from "@/lib/supabase/types";
import { buildCreativeDocumentFromLayout } from "@/lib/creative/document/factory";
import { assertRenderableCreativeDocument } from "@/lib/creative/document/validate";
import type { CreativeDocument } from "@/lib/creative/document/schema";
import type { AspectRatio, LayoutId, ProductionMode } from "@/lib/creative/types";

export function isEligibleManualProductPhoto(photo: ProductPhoto): boolean {
  return photo.active === true && photo.match_status === "confirmed";
}

/**
 * Create a branded product advertisement document using only confirmed
 * product photography, an existing layout, and operator-supplied copy.
 * Zero AI provider calls.
 */
export function createManualProductAdvertisementDocument(params: {
  companyId: string;
  brandConfig: BrandConfig;
  companyName: string;
  photo: ProductPhoto;
  headline: string;
  supportingText?: string | null;
  callToAction?: string | null;
  verifiedProductFacts: string[];
  layoutId?: LayoutId;
  aspectRatio?: AspectRatio;
  createdBy?: string | null;
  documentId?: string;
  backgroundStyle?: string | null;
  backgroundPlateUrl?: string | null;
}): CreativeDocument {
  if (!isEligibleManualProductPhoto(params.photo)) {
    throw new Error(
      "Manual product advertisements require a confirmed active product photograph."
    );
  }
  if (params.photo.company_id !== params.companyId) {
    throw new Error("Product photograph does not belong to this company.");
  }
  if (params.brandConfig.company_id !== params.companyId) {
    throw new Error("Brand configuration does not belong to this company.");
  }
  const url = params.photo.optimized_url || params.photo.photo_url;
  if (!url) {
    throw new Error("Confirmed product photograph has no usable image URL.");
  }
  if (params.verifiedProductFacts.length === 0) {
    throw new Error(
      "Manual product advertisements require verified product information."
    );
  }

  const document = buildCreativeDocumentFromLayout({
    documentId: params.documentId,
    backgroundStyle: params.backgroundStyle ?? "clean_light_studio",
    backgroundPlateUrl: params.backgroundPlateUrl ?? null,
    companyId: params.companyId,
    brandConfig: params.brandConfig,
    companyName: params.companyName,
    layoutId: params.layoutId ?? "product_spotlight",
    aspectRatio: params.aspectRatio ?? "1:1",
    productionMode: "protected_product",
    creativeStyle: "premium_studio",
    headline: params.headline,
    supportingText: params.supportingText,
    callToAction: params.callToAction,
    verifiedProductFacts: params.verifiedProductFacts,
    logoUrl: params.brandConfig.logo_url,
    product: {
      id: params.photo.id,
      sku: params.photo.sku,
      name: params.photo.name,
      url,
      mimeType: params.photo.mime_type,
      hasTransparency: params.photo.has_transparency,
    },
    source: "manual",
    createdBy: params.createdBy ?? null,
    notes: [
      "Manual product advertisement created without AI provider calls.",
    ],
  });

  return assertRenderableCreativeDocument(document, {
    requireConfirmedProduct: true,
    productEligible: true,
  });
}

export function createManualAdvertisementDocument(params: {
  companyId: string;
  brandConfig: BrandConfig;
  companyName: string;
  photo?: ProductPhoto | null;
  headline: string;
  supportingText?: string | null;
  callToAction?: string | null;
  verifiedProductFacts?: string[];
  layoutId?: LayoutId;
  aspectRatio?: AspectRatio;
  createdBy?: string | null;
  documentId?: string;
  backgroundStyle?: string | null;
  backgroundPlateUrl?: string | null;
}): CreativeDocument {
  if (params.photo) {
    return createManualProductAdvertisementDocument({
      ...params,
      photo: params.photo,
      verifiedProductFacts: params.verifiedProductFacts ?? [],
    });
  }

  if (params.brandConfig.company_id !== params.companyId) {
    throw new Error("Brand configuration does not belong to this company.");
  }
  if (!params.headline.trim()) {
    throw new Error("A headline is required.");
  }

  const layoutId = params.layoutId ?? "seasonal_campaign";
  const productionMode: ProductionMode = params.backgroundPlateUrl
    ? "freeform_generation"
    : "template_based";

  const document = buildCreativeDocumentFromLayout({
    documentId: params.documentId,
    companyId: params.companyId,
    brandConfig: params.brandConfig,
    companyName: params.companyName,
    layoutId,
    aspectRatio: params.aspectRatio ?? "1:1",
    productionMode,
    creativeStyle: layoutId === "seasonal_campaign" ? "seasonal" : "lifestyle",
    headline: params.headline,
    supportingText: params.supportingText,
    callToAction: params.callToAction,
    verifiedProductFacts: params.verifiedProductFacts ?? [],
    logoUrl: params.brandConfig.logo_url,
    backgroundPlateUrl: params.backgroundPlateUrl ?? null,
    backgroundStyle: params.backgroundStyle ?? null,
    source: "manual",
    createdBy: params.createdBy ?? null,
    notes: ["Manual advertisement created without AI provider calls."],
  });

  return assertRenderableCreativeDocument(document);
}
