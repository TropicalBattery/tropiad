import {
  briefFromConceptFallback,
  defaultAspectRatio,
  defaultCreativeStyle,
  layoutForStyle,
  parseCreativeBrief,
} from "@/lib/creative/brief";
import {
  brandPaletteFromConfig,
  fetchImageBuffer,
  fetchLogoBuffer,
} from "@/lib/creative/brand-palette";
import { composeAdvertisement } from "@/lib/creative/compose";
import { hashCompositionSeed } from "@/lib/creative/document/ids";
import { buildCreativeDocumentFromLayout } from "@/lib/creative/document/factory";
import type { CreativeDocument } from "@/lib/creative/document/schema";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig, Post, ProductPhoto } from "@/lib/supabase/types";
import type { AspectRatio, LayoutId, ProductionMode } from "@/lib/creative/types";
import { LAYOUT_IDS, PRODUCTION_MODES } from "@/lib/creative/types";

export type ImportStillPostResult = {
  document: CreativeDocument;
  mutatedPost: false;
};

function isLayoutId(value: string | null | undefined): value is LayoutId {
  return Boolean(value && (LAYOUT_IDS as readonly string[]).includes(value));
}

function isProductionMode(value: string | null | undefined): value is ProductionMode {
  return Boolean(value && (PRODUCTION_MODES as readonly string[]).includes(value));
}

async function findLatestPlatePath(params: {
  companyId: string;
  postId: string;
}): Promise<string | null> {
  const admin = createAdminClient();
  const folder = `${params.companyId}/${params.postId}`;
  const { data } = await admin.storage.from("post-media").list(folder, {
    limit: 80,
    sortBy: { column: "created_at", order: "desc" },
  });
  const plate = (data ?? []).find((file) =>
    /^ai-plate-.*\.(jpg|jpeg|png|webp)$/i.test(file.name)
  );
  return plate ? `${folder}/${plate.name}` : null;
}

/**
 * Read-only reconstruction of a CreativeDocument from an existing still post.
 * Does not write to ads.posts or replace live artwork.
 */
export async function importCreativeDocumentFromPost(params: {
  post: Post;
  brandConfig: BrandConfig;
  companyName: string;
  productPhoto?: ProductPhoto | null;
  documentId?: string;
}): Promise<ImportStillPostResult> {
  if (params.post.content_type.trim().toLowerCase() !== "image") {
    throw new Error("Phase 4A import supports static image advertisements only.");
  }
  if (params.brandConfig.company_id !== params.post.company_id) {
    throw new Error("Brand configuration does not belong to this advertisement's company.");
  }
  if (params.productPhoto && params.productPhoto.company_id !== params.post.company_id) {
    throw new Error("Product photograph does not belong to this advertisement's company.");
  }

  const brief =
    parseCreativeBrief(params.post.creative_brief) ??
    briefFromConceptFallback({
      concept: params.post.concept ?? "",
      contentCategory: params.post.content_category,
      featuredSku: params.post.overstock_sku ?? params.productPhoto?.sku ?? null,
    });
  const style = (params.post.creative_style as typeof brief.creative_style) ??
    defaultCreativeStyle(brief, params.post.content_category);
  const layoutId = (
    isLayoutId(brief.layout_id)
      ? brief.layout_id
      : layoutForStyle(style ?? defaultCreativeStyle(brief, params.post.content_category))
  ) as LayoutId;
  const aspectRatio = (params.post.aspect_ratio ??
    brief.aspect_ratio ??
    defaultAspectRatio(brief)) as AspectRatio;
  const notes: string[] = [];

  const platePath = await findLatestPlatePath({
    companyId: params.post.company_id,
    postId: params.post.id,
  });
  const plateUrl = platePath
    ? createAdminClient().storage.from("post-media").getPublicUrl(platePath).data
        .publicUrl
    : null;

  if (!plateUrl) {
    notes.push(
      "Original photographic plate was not recovered; reconstruction uses the branded compositor background instead of claiming pixel-perfect artwork."
    );
  } else {
    notes.push(
      "Layer geometry was recalculated from the current compositor because original measured boxes were not persisted."
    );
  }
  const fidelity: CreativeDocument["provenance"]["fidelity"] = "reconstructed";

  const productEligible =
    params.productPhoto?.active === true &&
    params.productPhoto.match_status === "confirmed";
  const productUrl = productEligible
    ? params.productPhoto?.optimized_url || params.productPhoto?.photo_url || null
    : null;
  if (params.productPhoto && !productEligible) {
    notes.push(
      "Linked product photograph is not confirmed and active, so it was not treated as authentic artwork."
    );
  }

  const palette = brandPaletteFromConfig(params.brandConfig);
  const logoBuffer = await fetchLogoBuffer(params.brandConfig.logo_url);
  const backgroundBuffer = plateUrl ? await fetchImageBuffer(plateUrl) : null;
  const productBuffer =
    productUrl && params.productPhoto
      ? await fetchImageBuffer(productUrl)
      : null;

  const composed = await composeAdvertisement({
    layoutId,
    aspectRatio,
    brand: palette,
    logoBuffer,
    companyName: params.companyName,
    text: {
      headline: brief.headline || params.companyName,
      supportingText: brief.supporting_text,
      callToAction: brief.call_to_action,
    },
    product:
      productBuffer && params.productPhoto
        ? {
            buffer: productBuffer,
            mimeType: params.productPhoto.mime_type,
            hasTransparency: params.productPhoto.has_transparency,
            sku: params.productPhoto.sku,
            name: params.productPhoto.name,
          }
        : null,
    variationSeed: hashCompositionSeed(`${params.post.id}${layoutId}`),
    seasonalAccent: style === "seasonal" ? palette.accent : null,
    facts: brief.verified_product_facts,
    backgroundImageBuffer: backgroundBuffer,
  });

  const document = buildCreativeDocumentFromLayout({
    documentId: params.documentId,
    companyId: params.post.company_id,
    postId: params.post.id,
    brandConfig: params.brandConfig,
    companyName: params.companyName,
    layoutId,
    aspectRatio,
    productionMode:
      (isProductionMode(params.post.production_mode)
        ? params.post.production_mode
        : brief.production_mode) ||
      (productBuffer ? "protected_product" : "freeform_generation"),
    creativeStyle: params.post.creative_style ?? style ?? null,
    headline: brief.headline || params.companyName,
    supportingText: brief.supporting_text,
    callToAction: brief.call_to_action,
    verifiedProductFacts: brief.verified_product_facts,
    logoUrl: params.brandConfig.logo_url,
    backgroundPlateUrl: plateUrl,
    originalArtworkUrl: params.post.image_url,
    product:
      params.productPhoto && productUrl
        ? {
            id: params.productPhoto.id,
            sku: params.productPhoto.sku,
            name: params.productPhoto.name,
            url: productUrl,
            mimeType: params.productPhoto.mime_type,
            hasTransparency: params.productPhoto.has_transparency,
          }
        : null,
    source: "imported_post",
    importedFromPostId: params.post.id,
    fidelity,
    notes,
    variationSeedKey: `${params.post.id}${layoutId}`,
    placements: composed.placements,
    typography: composed.typography,
  });

  return { document, mutatedPost: false };
}
