import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig } from "@/lib/supabase/types";
import {
  alignPhotographicPromptWithConcept,
  briefFromConceptFallback,
  defaultAspectRatio,
  defaultCreativeStyle,
  layoutForStyle,
  parseCreativeBrief,
  preferredProductionMode,
  requiresAuthenticProductPhoto,
  type CreativeBrief,
} from "@/lib/creative/brief";
import {
  brandPaletteFromConfig,
  fetchImageBuffer,
  fetchLogoBuffer,
} from "@/lib/creative/brand-palette";
import { composeAdvertisement } from "@/lib/creative/compose";
import {
  getCreativeGenerationPolicy,
  isStaticAiImageEnabled,
  resolveProductionMode,
} from "@/lib/creative/policy";
import type {
  AspectRatio,
  LayoutId,
  ProductionMode,
  StillMediaProvider,
} from "@/lib/creative/types";
import { ImageProviderError } from "@/lib/creative/image-providers/types";

const PHOTOGRAPHIC_SCENE_CUE =
  /\b(vehicle|vehicles|truck|trucks|van|vans|minibus|suv|car|cars|fleet|road|highway|driver|drivers|technician|mechanic|garage|depot|warehouse|yard|coastal|mountain|sunset|sunrise|golden hour|lifestyle|photo|photograph|candid|street|traffic|parish|family)\b/i;

/**
 * Determine whether a `template_based` creative brief with no authentic product
 * photograph actually requires a photographic background plate instead of a
 * plain SVG gradient (e.g. a product-hero layout without product/facts, or a
 * brief whose visual_direction explicitly calls for real-world fleet/vehicle/lifestyle scenes).
 */
export function templateBriefRequiresPhotographicBackground(params: {
  brief: CreativeBrief;
  layoutId: LayoutId;
  hasProduct: boolean;
}): boolean {
  if (params.hasProduct) return false;
  const factsCount = (params.brief.verified_product_facts ?? []).filter(
    (f) => f.trim().length > 0
  ).length;

  // Product-hero layouts without a product photo and without structured
  // multi-point infographic facts cannot render as a plain dark template.
  if (
    (params.layoutId === "technical_highlight" ||
      params.layoutId === "product_spotlight") &&
    factsCount < 2
  ) {
    return true;
  }

  // Non-infographic template briefs whose visual direction explicitly asks
  // for real-world scenes (vehicles, fleet yards, roads, drivers, etc.) should
  // receive a real photographic plate rather than a plain gradient.
  if (params.layoutId !== "educational_graphic") {
    const direction = [
      params.brief.visual_direction ?? "",
      params.brief.background_description ?? "",
    ]
      .join(" ")
      .trim();
    if (direction && PHOTOGRAPHIC_SCENE_CUE.test(direction)) {
      return true;
    }
  }

  return false;
}

const POST_MEDIA_BUCKET = "post-media";

export type ProduceStillParams = {
  postId: string;
  companyId: string;
  concept: string;
  contentCategory?: string | null;
  brandConfig: BrandConfig;
  companyName?: string | null;
  creativeBrief?: CreativeBrief | null;
  featuredProductId?: string | null;
  runId?: string | null;
  /** Injected paid generators — kept optional so tests can avoid API calls. */
  generateFreeform?: (args: {
    prompt: string;
    aspectRatio: AspectRatio;
  }) => Promise<{ imageUrl: string; mediaProvider: StillMediaProvider }>;
  generatePremiumReference?: (args: {
    prompt: string;
    inputImageUrl: string;
    aspectRatio: AspectRatio;
  }) => Promise<{ imageUrl: string; mediaProvider: StillMediaProvider }>;
  visualPrompt?: string;
  /**
   * Optional pre-generated AI empty plate (local reuse). When set for
   * background_source=ai_empty_plate, skips external image generation.
   */
  emptyBackgroundBuffer?: Buffer | null;
};

export type ProduceStillResult = {
  imageUrl: string;
  mediaProvider: StillMediaProvider;
  productionMode: ProductionMode;
  requestedProductionMode: ProductionMode;
  creativeStyle: string;
  layoutId: string | null;
  aspectRatio: AspectRatio;
  featuredProductSku: string | null;
  warnings: string[];
  estimatedCostUsd: number;
  /** True when artwork is composition-only / template after an AI failure path was refused. */
  aiGenerationFailed?: boolean;
  aiFailureReason?: string | null;
  requestedImageProvider?: string | null;
  actualImageProvider?: string | null;
};

async function uploadJpeg(params: {
  companyId: string;
  postId: string;
  buffer: Buffer;
}): Promise<string> {
  const admin = createAdminClient();
  const storagePath = `${params.companyId}/${params.postId}/image-${Date.now()}.jpg`;
  const { error } = await admin.storage
    .from(POST_MEDIA_BUCKET)
    .upload(storagePath, params.buffer, {
      contentType: "image/jpeg",
      upsert: true,
    });
  if (error) {
    throw new Error(`Image upload failed: ${error.message}`);
  }
  const {
    data: { publicUrl },
  } = admin.storage.from(POST_MEDIA_BUCKET).getPublicUrl(storagePath);
  if (!publicUrl) {
    throw new Error("Image upload failed: could not resolve public URL.");
  }
  return publicUrl;
}

async function loadEligibleProduct(
  featuredProductId: string | null | undefined,
  options?: { liveUat?: boolean }
) {
  if (!featuredProductId) {
    return { product: null, warning: null as string | null };
  }
  const admin = createAdminClient();
  const { data: product } = await admin
    .from("product_photos")
    .select(
      "id, photo_url, optimized_url, name, sku, active, match_status, role, mime_type, has_transparency"
    )
    .eq("id", featuredProductId)
    .maybeSingle();

  if (!product) {
    return {
      product: null,
      warning:
        "Featured product photograph could not be resolved; refusing silent substitution.",
    };
  }

  const { isLiveUatAllowlistedProductId } = await import(
    "@/lib/live-uat/product-refs"
  );
  const { isPhase3ControlledUatEnabled } = await import(
    "@/lib/phase3-uat/controlled"
  );
  const { isPhase3ControlledUatAllowlistedSku } = await import(
    "@/lib/phase3-uat/product-allowlist"
  );
  const liveUatOverride =
    options?.liveUat === true &&
    isLiveUatAllowlistedProductId(product.id) &&
    product.match_status === "confirmed";
  const controlledUatOverride =
    isPhase3ControlledUatEnabled() &&
    product.match_status === "confirmed" &&
    isPhase3ControlledUatAllowlistedSku(product.sku);

  const eligible =
    (product.active === true && product.match_status === "confirmed") ||
    liveUatOverride ||
    controlledUatOverride;
  if (!eligible) {
    return {
      product: null,
      warning: `Featured product "${product.name}" is not confirmed/active; refusing automatic inventory reference substitution.`,
    };
  }

  return {
    product,
    warning:
      liveUatOverride || controlledUatOverride
        ? `Controlled UAT product reference used for confirmed inactive SKU ${product.sku} (production active flag unchanged).`
        : null,
  };
}

export async function produceStillAdvertisement(
  params: ProduceStillParams
): Promise<ProduceStillResult> {
  const warnings: string[] = [];
  const policy = getCreativeGenerationPolicy();
  const { isLiveUatConcept, isPhase23LiveUatConcept } = await import(
    "@/lib/live-uat/isolation"
  );
  const liveUat = isLiveUatConcept(params.concept);
  let featuredProductId = params.featuredProductId ?? null;
  let brief =
    parseCreativeBrief(params.creativeBrief) ??
    briefFromConceptFallback({
      concept: params.concept,
      contentCategory: params.contentCategory,
      featuredSku: null,
    });

  // Fixed A–E scenario locks apply only to the archived Phase 2.3 session.
  // Validation / normal Run Now leave Claude's production_mode intact.
  if (liveUat && isPhase23LiveUatConcept(params.concept)) {
    const {
      enforceLiveUatScenarioBrief,
      liveUatScenarioRequirements,
      detectLiveUatScenario,
    } = await import("@/lib/live-uat/scenario");
    brief = enforceLiveUatScenarioBrief(params.concept, brief);
    const scenario = detectLiveUatScenario(params.concept);
    const req = liveUatScenarioRequirements(scenario);
    if (req?.featuredProductId && !featuredProductId) {
      featuredProductId = req.featuredProductId;
    }
  }

  const { product, warning: productWarning } = await loadEligibleProduct(
    featuredProductId,
    { liveUat }
  );
  if (productWarning) {
    warnings.push(productWarning);
  }

  const requested = preferredProductionMode(brief, Boolean(product));
  // Never auto-select premium merely because a photo exists.
  let requestedSafe: ProductionMode =
    requested === "premium_reference" &&
    brief.production_mode !== "premium_reference"
      ? product
        ? "protected_product"
        : "freeform_generation"
      : requested;

  if (liveUat && brief.production_mode) {
    requestedSafe = brief.production_mode;
  }

  // Only exact SKU / protected-product intents require an authentic photo.
  // Lifestyle, brand awareness, educational, seasonal, and engagement freeform
  // remain eligible even when a featured_product_id exists for inventory context.
  const needsAuthenticPhoto =
    requestedSafe === "protected_product" ||
    requestedSafe === "premium_reference" ||
    requiresAuthenticProductPhoto(brief);

  if (needsAuthenticPhoto && !product) {
    throw new Error(
      productWarning ??
        `Protected/exact-SKU advertisement requires a verified product photograph (sku=${brief.featured_product_sku ?? "n/a"}). Refusing freeform imitation.`
    );
  }

  const resolution = resolveProductionMode({
    requested: requestedSafe,
    hasEligibleProductPhoto: Boolean(product),
    policy,
  });
  if (resolution.selected !== resolution.requested) {
    warnings.push(resolution.reason);
  }
  if (
    resolution.selected === "freeform_generation" &&
    needsAuthenticPhoto
  ) {
    throw new Error(
      "Protected/exact-SKU creative resolved to freeform_generation; refusing AI product imitation."
    );
  }

  const style = defaultCreativeStyle(brief, params.contentCategory);
  const layoutId = brief.layout_id ?? layoutForStyle(style);
  const aspectRatio = defaultAspectRatio(brief);
  const companyName = params.companyName?.trim() || "Tropical Battery";

  // Guard against empty dark template compositions when a template_based brief
  // has no product photo and requires real scene/fleet/vehicle imagery (or uses
  // a product-hero layout like technical_highlight without structured facts).
  let effectiveSelectedMode = resolution.selected;
  if (
    effectiveSelectedMode === "template_based" &&
    !product &&
    templateBriefRequiresPhotographicBackground({
      brief,
      layoutId,
      hasProduct: false,
    })
  ) {
    if (params.emptyBackgroundBuffer?.length) {
      // Caller supplied a persisted background plate (e.g. local replay/tests).
      warnings.push(
        "Template brief requires photographic imagery; compositing over supplied background plate."
      );
    } else if (isStaticAiImageEnabled(policy) && params.generateFreeform) {
      effectiveSelectedMode = "freeform_generation";
      warnings.push(
        `Upgraded template_based brief (${layoutId}, no product photo) to freeform_generation so required visual imagery is generated instead of an empty template canvas.`
      );
    } else {
      throw new ImageProviderError(
        `Creative brief (${layoutId}) requires photographic or product imagery, but no product photo, background plate, or enabled static AI image provider is available. Refusing empty-canvas template output.`,
        { code: "disabled", provider: "unknown" }
      );
    }
  }

  if (
    effectiveSelectedMode === "protected_product" ||
    effectiveSelectedMode === "template_based"
  ) {
    if (
      effectiveSelectedMode === "protected_product" &&
      !product
    ) {
      throw new Error(
        productWarning ??
          "Protected product composition requires a verified product photograph."
      );
    }

    let productInput: {
      buffer: Buffer;
      mimeType?: string | null;
      hasTransparency?: boolean | null;
      sku?: string | null;
      name?: string | null;
    } | null = null;

    if (product && effectiveSelectedMode === "protected_product") {
      const url = product.optimized_url || product.photo_url;
      if (!url) {
        throw new Error(
          `Verified product "${product.name}" has no usable photograph URL.`
        );
      }
      productInput = {
        buffer: await fetchImageBuffer(url),
        mimeType: product.mime_type,
        hasTransparency: product.has_transparency,
        sku: product.sku,
        name: product.name,
      };
    }

    let backgroundImageBuffer: Buffer | null =
      effectiveSelectedMode === "template_based" && params.emptyBackgroundBuffer?.length
        ? params.emptyBackgroundBuffer
        : null;
    let backgroundCostUsd = 0;
    let actualImageProvider: string | null = backgroundImageBuffer
      ? "reused-plate"
      : null;
    // Explicit opt-in only — background_description alone must not call AI.
    const wantsAiBackground =
      effectiveSelectedMode === "protected_product" &&
      policy.protectedAiBackgroundEnabled &&
      brief.background_source === "ai_empty_plate";

    if (wantsAiBackground) {
      if (params.emptyBackgroundBuffer?.length) {
        backgroundImageBuffer = params.emptyBackgroundBuffer;
        actualImageProvider = "reused-empty-plate";
        warnings.push(
          "Protected AI empty-plate reused from provided buffer; authentic product photo composited via Sharp."
        );
      } else {
        if (!params.generateFreeform) {
          throw new Error(
            "Protected AI empty-plate background requested but freeform generator is not configured."
          );
        }
        if (!isStaticAiImageEnabled(policy)) {
          throw new Error(
            "Protected AI empty-plate background requires Cloudflare or Replicate static AI to be enabled."
          );
        }
        const scene =
          brief.background_description?.trim() ||
          "Empty seamless studio surface with soft directional lighting, no products, no logos, no text, no people.";
        const bgPrompt = alignPhotographicPromptWithConcept({
          prompt: [
            "Empty branded advertising backdrop only. No products, no bottles, no batteries, no packaging, no logos, no text, no watermarks, no people.",
            "Photoreal empty scene suitable for compositing a real product photograph later.",
            scene,
          ].join(" "),
          concept: params.concept,
          brief,
        });
        try {
          const generated = await params.generateFreeform({
            prompt: bgPrompt,
            aspectRatio,
          });
          backgroundImageBuffer = await fetchImageBuffer(generated.imageUrl);
          backgroundCostUsd = 0;
          actualImageProvider = generated.mediaProvider;
          warnings.push(
            `Protected AI empty-plate background generated via ${generated.mediaProvider}; original product photograph preserved in Sharp composite.`
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          throw new ImageProviderError(
            `Protected AI background generation failed; refusing silent template success. ${message}`,
            {
              code:
                error instanceof ImageProviderError ? error.code : "unknown",
              provider:
                error instanceof ImageProviderError ? error.provider : "unknown",
              cause: error,
            }
          );
        }
      }
    } else if (
      effectiveSelectedMode === "protected_product" &&
      brief.background_description?.trim()
    ) {
      warnings.push(
        "background_description present but background_source is not ai_empty_plate — using programmatic Sharp/SVG background (no external image request)."
      );
    }

    const logoBuffer = await fetchLogoBuffer(params.brandConfig.logo_url);
    const composed = await composeAdvertisement({
      layoutId,
      aspectRatio,
      brand: brandPaletteFromConfig(params.brandConfig),
      logoBuffer,
      companyName,
      text: {
        headline: brief.headline || companyName,
        supportingText: brief.supporting_text,
        callToAction: brief.call_to_action,
      },
      product: productInput,
      variationSeed: hashSeed(params.postId + layoutId),
      seasonalAccent:
        style === "seasonal" ? brandPaletteFromConfig(params.brandConfig).accent : null,
      facts: brief.verified_product_facts,
      backgroundImageBuffer,
    });

    const imageUrl = await uploadJpeg({
      companyId: params.companyId,
      postId: params.postId,
      buffer: composed.buffer,
    });

    return {
      imageUrl,
      mediaProvider: composed.mediaProvider,
      productionMode: composed.productionMode,
      requestedProductionMode: requestedSafe,
      creativeStyle: style,
      layoutId: composed.layoutId,
      aspectRatio,
      featuredProductSku: product?.sku ?? brief.featured_product_sku ?? null,
      warnings,
      estimatedCostUsd: backgroundCostUsd,
      requestedImageProvider: wantsAiBackground ? "cloudflare|replicate" : null,
      actualImageProvider,
    };
  }

  if (effectiveSelectedMode === "premium_reference") {
    if (!policy.fluxKontextEnabled || !policy.paidImageTestingEnabled) {
      throw new Error(
        "Premium reference generation is disabled by policy (CREATIVE_FLUX_KONTEXT_ENABLED / CREATIVE_PAID_IMAGE_TESTING)."
      );
    }
    if (!product) {
      throw new Error(
        "Premium reference generation requires a verified product photograph."
      );
    }
    if (!params.generatePremiumReference) {
      throw new Error("Premium reference generator is not configured.");
    }
    const inputImageUrl = product.optimized_url || product.photo_url;
    if (!inputImageUrl) {
      throw new Error("Product photograph URL missing for premium reference.");
    }
    const generated = await params.generatePremiumReference({
      prompt: params.visualPrompt || params.concept,
      inputImageUrl,
      aspectRatio,
    });
    return {
      imageUrl: generated.imageUrl,
      mediaProvider: generated.mediaProvider,
      productionMode: "premium_reference",
      requestedProductionMode: requestedSafe,
      creativeStyle: style,
      layoutId: null,
      aspectRatio,
      featuredProductSku: product.sku,
      warnings,
      estimatedCostUsd: 0.04,
      requestedImageProvider: "replicate-kontext",
      actualImageProvider: generated.mediaProvider,
    };
  }

  // freeform_generation — allow zero-cost reuse of a persisted AI plate (e.g. headline revision)
  let plateBuffer: Buffer;
  let mediaProvider: StillMediaProvider;
  if (params.emptyBackgroundBuffer?.length) {
    plateBuffer = params.emptyBackgroundBuffer;
    mediaProvider = "template-composition";
  } else {
    if (!isStaticAiImageEnabled(policy)) {
      throw new ImageProviderError(
        "Freeform AI generation is disabled (Cloudflare/Replicate static AI off). Refusing silent template success for an AI-required creative.",
        { code: "disabled", provider: "unknown" }
      );
    }
    if (!params.generateFreeform) {
      throw new Error("Freeform generator is not configured.");
    }

    const alignedPrompt = alignPhotographicPromptWithConcept({
      prompt: params.visualPrompt || brief.visual_direction || params.concept,
      concept: params.concept,
      brief,
    });

    const generated = await params.generateFreeform({
      prompt: alignedPrompt,
      aspectRatio,
    });
    plateBuffer = await fetchImageBuffer(generated.imageUrl);
    mediaProvider = generated.mediaProvider;
  }

  // Retain original AI plate, then apply official logo + headline/CTA
  // via local composition (no second AI image request).
  const logoBuffer = await fetchLogoBuffer(params.brandConfig.logo_url);
  const branded = await composeAdvertisement({
    layoutId: layoutId ?? "lifestyle_awareness",
    aspectRatio,
    brand: brandPaletteFromConfig(params.brandConfig),
    logoBuffer,
    companyName,
    text: {
      headline: brief.headline || companyName,
      supportingText: brief.supporting_text,
      callToAction: brief.call_to_action,
    },
    product: null,
    variationSeed: hashSeed(params.postId + "freeform-brand"),
    backgroundImageBuffer: plateBuffer,
    facts: brief.verified_product_facts,
  });
  const brandedUrl = await uploadJpeg({
    companyId: params.companyId,
    postId: params.postId,
    buffer: branded.buffer,
  });
  warnings.push(
    "Freeform AI plate retained as background; logo/headline/CTA applied via Sharp composition (no extra AI image call)."
  );

  return {
    imageUrl: brandedUrl,
    mediaProvider,
    productionMode: "freeform_generation",
    requestedProductionMode: requestedSafe,
    creativeStyle: style,
    layoutId: branded.layoutId,
    aspectRatio,
    featuredProductSku: product?.sku ?? null,
    warnings,
    estimatedCostUsd: 0,
    requestedImageProvider: params.emptyBackgroundBuffer?.length
      ? null
      : "cloudflare",
    actualImageProvider: params.emptyBackgroundBuffer?.length
      ? "reused-plate"
      : mediaProvider,
  };
}

function hashSeed(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return (hash % 1000) / 1000;
}
