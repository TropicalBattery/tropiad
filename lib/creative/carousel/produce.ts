import { createAdminClient } from "@/lib/supabase/admin";
import type { CreativeBrief } from "@/lib/creative/brief";
import {
  assertAllSlidesReady,
  buildCarouselDocumentFromBrief,
  buildDefaultCarouselDocument,
  parseCarouselDocument,
} from "@/lib/creative/carousel/document";
import { composeCarouselSlide } from "@/lib/creative/carousel/compose-slide";
import type { CarouselDocument } from "@/lib/creative/carousel/types";
import { isCarouselProductionEnabled } from "@/lib/creative/capabilities";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import type { BrandPalette, LayoutId } from "@/lib/creative/types";

const BUCKET = "post-media";

async function uploadSlide(params: {
  companyId: string;
  postId: string;
  index: number;
  buffer: Buffer;
}): Promise<{ publicUrl: string; path: string }> {
  const admin = createAdminClient();
  const path = `${params.companyId}/${params.postId}/carousel-${params.index}-${Date.now()}.jpg`;
  const { error } = await admin.storage.from(BUCKET).upload(path, params.buffer, {
    contentType: "image/jpeg",
    upsert: true,
  });
  if (error) {
    throw new Error(`Carousel slide upload failed: ${error.message}`);
  }
  const { data } = admin.storage.from(BUCKET).getPublicUrl(path);
  return { publicUrl: data.publicUrl, path };
}

async function persistSlideRow(params: {
  postId: string;
  companyId: string;
  index: number;
  role: string;
  headline: string;
  supportingText?: string | null;
  ctaText?: string | null;
  imageUrl: string;
  storagePath: string;
}): Promise<boolean> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const row = {
    post_id: params.postId,
    company_id: params.companyId,
    slide_index: params.index,
    role: params.role,
    headline: params.headline,
    supporting_text: params.supportingText ?? null,
    cta_text: params.ctaText ?? null,
    image_url: params.imageUrl,
    storage_path: params.storagePath,
    status: "ready",
    error_message: null,
    media_provider: "programmatic-carousel",
    generation_attempts: 1,
    updated_at: now,
  };

  const { error } = await admin.from("carousel_slides" as "posts").upsert(row as never, {
    onConflict: "post_id,slide_index",
  });

  // Table may not exist until migration — soft-fail persistence.
  if (error && /carousel_slides|relation|schema cache/i.test(error.message)) {
    return false;
  }
  if (error) {
    throw new Error(error.message);
  }
  return true;
}

/**
 * Produce a full multi-slide carousel for a post.
 * Uses programmatic Sharp/SVG slides; optional product photo on designated slides.
 * Does not mark the post ready until every slide validates.
 */
export async function produceCarouselAdvertisement(params: {
  postId: string;
  companyId: string;
  concept: string;
  brandName?: string;
  primaryColor?: string;
  brand?: BrandPalette;
  logoBuffer?: Buffer | null;
  productImageBuffer?: Buffer | null;
  productHasTransparency?: boolean;
  creativeBrief?: CreativeBrief | null;
  layoutId?: LayoutId;
  document?: CarouselDocument | null;
}): Promise<{
  coverImageUrl: string;
  slideUrls: string[];
  document: CarouselDocument;
  slidesTableUsed: boolean;
  qualityWarnings: string[];
}> {
  if (!isCarouselProductionEnabled()) {
    throw new Error(
      "Carousel production is disabled (CREATIVE_CAROUSEL_ENABLED). Enable after migration review."
    );
  }

  const document =
    params.document ??
    buildCarouselDocumentFromBrief({
      concept: params.concept,
      brief: params.creativeBrief,
      slideCount: 5,
    });
  const qualityWarnings: string[] = [];

  const admin = createAdminClient();
  await admin
    .from("posts")
    .update({
      carousel_document: document,
      pipeline_stage: "producing",
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.postId)
    .eq("company_id", params.companyId);

  const slideUrls: string[] = [];
  let slidesTableUsed = true;
  const statuses: { slide_index: number; status: string }[] = [];

  const brand: BrandPalette =
    params.brand ??
    ({
      primary: params.primaryColor ?? "#C8102E",
      secondary: "#111111",
      accent: "#F5C542",
      background: "#1A0A0A",
      textOnDark: "#FFFFFF",
      textOnLight: "#111111",
    } satisfies BrandPalette);

  for (const slide of document.slides) {
    try {
      const safeSlide = {
        ...slide,
        headline: stripInternalUatMarkers(slide.headline) || "Tropical Battery",
        supportingText: stripInternalUatMarkers(slide.supportingText) || null,
        ctaText: stripInternalUatMarkers(slide.ctaText) || null,
        instructions: stripInternalUatMarkers(slide.instructions) || null,
      };
      if (/__PHASE|Slide \d+ ·/i.test(slide.headline)) {
        qualityWarnings.push(
          `Slide ${slide.index + 1}: stripped internal metadata from headline before render.`
        );
      }
      const composed = await composeCarouselSlide({
        slide: safeSlide,
        totalSlides: document.slideCount,
        brandName: params.brandName,
        brand,
        logoBuffer: params.logoBuffer ?? null,
        productImageBuffer:
          slide.useProductPhoto && params.productImageBuffer
            ? params.productImageBuffer
            : null,
        productHasTransparency: params.productHasTransparency,
        layoutId: params.layoutId,
        aspectRatio: document.aspectRatio === "4:5" ? "4:5" : "1:1",
        seasonalAccent: brand.accent,
      });
      qualityWarnings.push(
        ...composed.warnings.map((w) => `Slide ${slide.index + 1}: ${w}`)
      );
      const uploaded = await uploadSlide({
        companyId: params.companyId,
        postId: params.postId,
        index: slide.index,
        buffer: composed.buffer,
      });
      slideUrls.push(uploaded.publicUrl);
      const persisted = await persistSlideRow({
        postId: params.postId,
        companyId: params.companyId,
        index: slide.index,
        role: slide.role,
        headline: safeSlide.headline,
        supportingText: safeSlide.supportingText,
        ctaText: safeSlide.ctaText,
        imageUrl: uploaded.publicUrl,
        storagePath: uploaded.path,
      });
      if (!persisted) slidesTableUsed = false;
      statuses.push({ slide_index: slide.index, status: "ready" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      statuses.push({ slide_index: slide.index, status: "failed" });
      const failPayload = {
        pipeline_stage: "failed" as const,
        error_message: `Carousel slide ${slide.index + 1} failed: ${message}`.slice(
          0,
          500
        ),
        error_code: "generation_failure",
        updated_at: new Date().toISOString(),
      };
      const { error: failError } = await admin
        .from("posts")
        .update(failPayload)
        .eq("id", params.postId);
      if (failError && /error_code/i.test(failError.message)) {
        await admin
          .from("posts")
          .update({
            pipeline_stage: "failed",
            error_message: failPayload.error_message,
            updated_at: failPayload.updated_at,
          })
          .eq("id", params.postId);
      }
      throw error;
    }
  }

  const readyCheck = assertAllSlidesReady(statuses, document.slideCount);
  if (!readyCheck.ok) {
    throw new Error(readyCheck.reason);
  }

  const coverImageUrl = slideUrls[0];
  const { error: readyError } = await admin
    .from("posts")
    .update({
      image_url: coverImageUrl,
      media_provider: "programmatic-carousel",
      pipeline_stage: "ready",
      error_message: null,
      carousel_document: {
        ...document,
        slideUrls,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.postId)
    .eq("company_id", params.companyId);

  if (readyError && /carousel_document/i.test(readyError.message)) {
    await admin
      .from("posts")
      .update({
        image_url: coverImageUrl,
        media_provider: "programmatic-carousel",
        pipeline_stage: "ready",
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", params.postId)
      .eq("company_id", params.companyId);
  } else if (readyError) {
    throw new Error(readyError.message);
  }

  return {
    coverImageUrl,
    slideUrls,
    document,
    slidesTableUsed,
    qualityWarnings,
  };
}

export async function retryCarouselSlide(params: {
  postId: string;
  companyId: string;
  slideIndex: number;
  concept: string;
  brandName?: string;
  primaryColor?: string;
  logoBuffer?: Buffer | null;
  productImageBuffer?: Buffer | null;
}): Promise<{ imageUrl: string }> {
  const admin = createAdminClient();
  const { data: post } = await admin
    .from("posts")
    .select("carousel_document, concept")
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .maybeSingle();

  let logoBuffer = params.logoBuffer ?? null;
  let brandPalette: BrandPalette = {
    primary: params.primaryColor ?? "#C8102E",
    secondary: "#111111",
    accent: "#F5C542",
    background: "#1A0A0A",
    textOnDark: "#FFFFFF",
    textOnLight: "#111111",
  };
  if (!logoBuffer) {
    const { data: brandCfg } = await admin
      .from("brand_configs")
      .select("primary_color, secondary_color, accent_color, logo_url")
      .eq("company_id", params.companyId)
      .maybeSingle();
    if (brandCfg) {
      const { brandPaletteFromConfig, fetchLogoBuffer } = await import(
        "@/lib/creative/brand-palette"
      );
      brandPalette = brandPaletteFromConfig(brandCfg as never);
      logoBuffer = await fetchLogoBuffer(brandCfg.logo_url);
    }
  }

  const document =
    parseCarouselDocument(post?.carousel_document) ??
    buildDefaultCarouselDocument({
      concept: params.concept || post?.concept || "Tropical Battery",
    });

  const slide = document.slides.find((s) => s.index === params.slideIndex);
  if (!slide) {
    throw new Error(`Slide ${params.slideIndex} not found in carousel document.`);
  }

  const composed = await composeCarouselSlide({
    slide: {
      ...slide,
      headline: stripInternalUatMarkers(slide.headline) || "Tropical Battery",
      supportingText: stripInternalUatMarkers(slide.supportingText) || null,
      ctaText: stripInternalUatMarkers(slide.ctaText) || null,
    },
    totalSlides: document.slideCount,
    brandName: params.brandName,
    brand: brandPalette,
    logoBuffer,
    productImageBuffer: params.productImageBuffer,
  });
  const uploaded = await uploadSlide({
    companyId: params.companyId,
    postId: params.postId,
    index: slide.index,
    buffer: composed.buffer,
  });
  await persistSlideRow({
    postId: params.postId,
    companyId: params.companyId,
    index: slide.index,
    role: slide.role,
    headline: slide.headline,
    supportingText: slide.supportingText,
    ctaText: slide.ctaText,
    imageUrl: uploaded.publicUrl,
    storagePath: uploaded.path,
  });

  return { imageUrl: uploaded.publicUrl };
}
