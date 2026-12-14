// Server-only: do not import this module into client components.
//
// Expected posts table columns (add via migration before running):
// -- visual_prompt: text
// -- media_provider: text
// -- media_generation_attempts: integer default 0
// -- video_operation_id: text
// -- (image_url, video_url, pipeline_stage, error_message already exist)
//
// Requires Supabase storage bucket: post-media (public read recommended)

import {
  estimateCompositionCost,
  logCostEvent,
} from "@/lib/agents/cost-tracking";
import type { MediaProvider, ProduceVisualParams } from "@/lib/agents/types";
import {
  checkVideoOperation,
} from "@/lib/agents/video";
import { writeVisualPrompt } from "@/lib/agents/visual-prompt";
import { requestProgrammaticVideoRender } from "@/lib/video/programmatic/render";
import { storyboardV2Schema } from "@/lib/video/programmatic/v2/types";
import { checkRunGate2Notification } from "@/lib/email/templates";
import { parseCreativeBrief } from "@/lib/creative/brief";
import {
  generateFreeformAiImage,
  generatePremiumReferenceAiImage,
} from "@/lib/creative/image-providers";
import { ImageProviderError } from "@/lib/creative/image-providers/types";
import { formatProviderErrorForLog } from "@/lib/creative/image-providers/sanitize";
import {
  claimPostForGeneration,
  isGenerationClaimToken,
  makeGenerationClaimToken,
  releaseGenerationClaim,
} from "@/lib/agents/generation-claim";
import {
  isCarouselProductionEnabled,
  isVideoProductionEnabled,
  carouselUnavailableMessage,
  videoUnavailableMessage,
} from "@/lib/creative/capabilities";
import { produceCarouselAdvertisement } from "@/lib/creative/carousel/produce";
import { produceStillAdvertisement } from "@/lib/creative/produce-still";
import type { AspectRatio } from "@/lib/creative/types";
import { classifyProductionError } from "@/lib/production/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig } from "@/lib/supabase/types";
import { composeVideo } from "@/lib/agents/video-composer";

const POST_MEDIA_BUCKET = "post-media";

type GenerateImageParams = {
  prompt: string;
  companyId: string;
  postId: string;
  runId?: string | null;
  featuredProductUrl?: string;
  /**
   * Premium Kontext path — must be explicitly enabled.
   * Presence of a product photo alone must not enable this.
   */
  usePremiumReference?: boolean;
  aspectRatio?: AspectRatio;
  /** When true, consume Live UAT Cloudflare/Replicate budgets. */
  liveUatBudget?: boolean;
};

function logStep(postId: string, step: string): void {
  console.log(`[produceVisual] ${postId} - ${step}`);
}

function sanitizeErrorMessage(error: unknown): string {
  const raw =
    error instanceof ImageProviderError
      ? `${error.message} [code=${error.code}; http=${error.httpStatus ?? "n/a"}; requestId=${error.requestId ?? "n/a"}]`
      : error instanceof Error
        ? error.message
        : String(error);
  const withoutSecrets = raw
    .replace(/Bearer\s+\S+/gi, "[redacted]")
    .replace(/r8_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/cfut_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/REPLICATE_API_KEY=\S+/gi, "[redacted]")
    .replace(/CLOUDFLARE_API_TOKEN=\S+/gi, "[redacted]")
    .replace(/AIza[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/GOOGLE_AI_API_KEY=\S+/gi, "[redacted]");
  return withoutSecrets.slice(0, 500);
}

function mediaProviderFromResult(
  provider: "cloudflare" | "replicate" | "replicate-kontext"
): MediaProvider {
  if (provider === "cloudflare") return "cloudflare-flux-schnell";
  if (provider === "replicate-kontext") return "flux-kontext";
  return "flux-schnell";
}

export async function generateImageFromPrompt(
  params: GenerateImageParams
): Promise<{ imageUrl: string; mediaProvider: MediaProvider }> {
  const {
    prompt,
    companyId,
    postId,
    runId,
    featuredProductUrl,
    usePremiumReference = false,
    aspectRatio = "1:1",
    liveUatBudget = false,
  } = params;

  try {
    const generated = usePremiumReference
      ? await generatePremiumReferenceAiImage({
          prompt,
          companyId,
          postId,
          runId,
          aspectRatio,
          liveUat: liveUatBudget,
          inputImageUrl: featuredProductUrl ?? "",
        })
      : await generateFreeformAiImage({
          prompt,
          companyId,
          postId,
          runId,
          aspectRatio,
          liveUat: liveUatBudget,
        });

    const admin = createAdminClient();
    const storagePath = `${companyId}/${postId}/ai-plate-${Date.now()}.jpg`;
    const { error: uploadError } = await admin.storage
      .from(POST_MEDIA_BUCKET)
      .upload(storagePath, generated.imageBuffer, {
        contentType: generated.mimeType || "image/jpeg",
        upsert: true,
      });
    if (uploadError) {
      throw new Error(`Image upload failed: ${uploadError.message}`);
    }
    const {
      data: { publicUrl },
    } = admin.storage.from(POST_MEDIA_BUCKET).getPublicUrl(storagePath);
    if (!publicUrl) {
      throw new Error("Image upload failed: could not resolve public URL.");
    }

    console.log(
      `[generateImage] ${postId} -- ${generated.provider} ok in ${generated.durationMs}ms requestId=${generated.requestId ?? "n/a"}`
    );

    return {
      imageUrl: publicUrl,
      mediaProvider: mediaProviderFromResult(generated.provider),
    };
  } catch (error) {
    console.error(
      "[generateImage] provider failure:",
      formatProviderErrorForLog(error)
    );
    throw error;
  }
}

/** Grace period before treating a producing post with no operation id as stranded. */
export const VIDEO_KICKOFF_GRACE_MS = 10 * 60 * 1000;

const VIDEO_NEVER_SUBMITTED_MESSAGE =
  "Video was never submitted for generation (no operation id)";

export async function markPostFailed(
  postId: string,
  error: unknown
): Promise<void> {
  const admin = createAdminClient();
  const classified = classifyProductionError(error);
  const errorMessage = sanitizeErrorMessage(
    classified.technicalDetail || error
  );

  const payload = {
    pipeline_stage: "failed" as const,
    error_message: errorMessage,
    error_code: classified.code,
    updated_at: new Date().toISOString(),
  };

  const { error: updateError } = await admin
    .from("posts")
    .update(payload)
    .eq("id", postId);

  // error_code column is additive — soft-fallback until migration.
  if (updateError && /error_code/i.test(updateError.message)) {
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: errorMessage,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);
  }
}

function normalizeContentType(
  value: string
): ProduceVisualParams["contentType"] {
  const normalized = value.trim().toLowerCase();
  if (normalized === "video" || normalized === "carousel") {
    return normalized;
  }

  return "image";
}

function isPastVideoKickoffGrace(
  timestamps: { updated_at?: string | null; created_at?: string | null }
): boolean {
  const raw = timestamps.updated_at ?? timestamps.created_at;
  if (!raw) {
    return true;
  }

  const ageMs = Date.now() - new Date(raw).getTime();
  return ageMs >= VIDEO_KICKOFF_GRACE_MS;
}

type VideoPostForBranding = {
  video_url: string;
  company_id: string;
  caption: string | null;
  concept: string | null;
  platform: string;
};

async function finalizeVideoWithCreatomate(
  postId: string,
  post: VideoPostForBranding
): Promise<void> {
  const admin = createAdminClient();

  const creatomateDisabled =
    (process.env.CREATOMATE_DISABLED ?? "").toLowerCase() === "true" ||
    (process.env.CREATOMATE_DISABLED ?? "") === "1" ||
    !(process.env.CREATOMATE_API_KEY ?? "").trim();

  if (post.video_url && !creatomateDisabled) {
    try {
      console.log(`[produceVisual] ${postId} -- sending to Creatomate`);
      const brandedUrl = await composeVideo({
        videoUrl: post.video_url,
        postId,
        companyId: post.company_id,
        caption: post.caption ?? post.concept ?? "",
        platform: post.platform ?? "instagram",
      });

      const { error: brandedError } = await admin
        .from("posts")
        .update({
          branded_video_url: brandedUrl,
          pipeline_stage: "ready",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId);

      if (brandedError) {
        throw new Error(`Post ready update failed: ${brandedError.message}`);
      }
    } catch (err) {
      console.error(
        `[produceVisual] ${postId} -- Creatomate failed, using raw video:`,
        err
      );

      const { error: readyError } = await admin
        .from("posts")
        .update({
          pipeline_stage: "ready",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId);

      if (readyError) {
        throw new Error(`Post ready update failed: ${readyError.message}`);
      }
    }
  } else {
    const { error: readyError } = await admin
      .from("posts")
      .update({
        pipeline_stage: "ready",
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);

    if (readyError) {
      throw new Error(`Post ready update failed: ${readyError.message}`);
    }
  }

  await checkRunGate2Notification(postId);
}

export async function produceVisual(params: ProduceVisualParams): Promise<void> {
  const {
    postId,
    companyId,
    concept,
    contentType,
    brandConfig,
    context,
    imageOnly = false,
  } = params;
  const admin = createAdminClient();

  logStep(
    postId,
    `starting for company ${companyId}${imageOnly ? " (image-only, no Claude)" : ""}`
  );

  const { data: post, error: postError } = await admin
    .from("posts")
    .select(
      "id, company_id, run_id, pipeline_stage, image_url, video_url, video_storyboard, suggested_time_tag, featured_product_id, overstock_sku, voice_over_script, content_category, concept, creative_brief, production_mode, creative_style, aspect_ratio, visual_prompt, caption"
    )
    .eq("id", postId)
    .single();

  // Phase 2 columns may be absent until the additive migration is applied.
  const postLegacyFallback =
    postError && /creative_brief|production_mode|creative_style|aspect_ratio|overstock_sku/i.test(postError.message)
      ? await admin
          .from("posts")
          .select(
            "id, company_id, pipeline_stage, image_url, video_url, suggested_time_tag, featured_product_id, voice_over_script, content_category, concept"
          )
          .eq("id", postId)
          .single()
      : null;

  const resolvedPost = postLegacyFallback?.data ?? post;
  const resolvedPostError = postLegacyFallback ? postLegacyFallback.error : postError;

  if (resolvedPostError || !resolvedPost) {
    throw new Error(resolvedPostError?.message ?? `Post ${postId} not found.`);
  }

  const postRow = resolvedPost as {
    id: string;
    company_id: string;
    pipeline_stage: string;
    image_url: string | null;
    video_url: string | null;
    suggested_time_tag: string | null;
    featured_product_id: string | null;
    overstock_sku?: string | null;
    voice_over_script: string | null;
    content_category?: string | null;
    concept?: string | null;
    creative_brief?: unknown;
    production_mode?: string | null;
    creative_style?: string | null;
    aspect_ratio?: string | null;
    visual_prompt?: string | null;
    caption?: string | null;
  };

  if (
    !imageOnly &&
    postRow.pipeline_stage === "ready" &&
    (postRow.image_url || postRow.video_url)
  ) {
    console.log(
      `[produceVisual] ${postId} - Visual already produced, skipping`
    );
    return;
  }

  try {
    const isVideo = contentType === "video";
    if (imageOnly && isVideo) {
      throw new Error("Image-only retry is not supported for video posts.");
    }

    if (isVideo && !isVideoProductionEnabled()) {
      throw new Error(videoUnavailableMessage());
    }

    const isCarousel = contentType === "carousel";
    if (isCarousel && !isCarouselProductionEnabled()) {
      throw new Error(carouselUnavailableMessage());
    }

    let claimToken: string | null = null;
    // Controlled / programmatic V3 must never enter pipeline_stage=producing with a
    // claim token: deployed video-poll selects producing posts and would treat them
    // as Veo jobs. Stay in visual/ideation until the MP4 is ready.
    const { isPhase3ControlledUatEnabled } = await import(
      "@/lib/phase3-uat/controlled"
    );

    // Block authentic product advertisement production until a confirmed active
    // product photograph is linked (never fabricate product packaging).
    if (!isPhase3ControlledUatEnabled()) {
      const { postRequiresAuthenticProductPhoto, evaluatePostPhotoReadiness } =
        await import("@/lib/products/photo-readiness");
      const postForReadiness = postRow as unknown as Parameters<
        typeof evaluatePostPhotoReadiness
      >[0]["post"];
      if (postRequiresAuthenticProductPhoto(postForReadiness)) {
        const { data: companyPhotos } = await admin
          .from("product_photos")
          .select(
            "id, name, sku, suggested_sku, match_status, active, role, photo_url, optimized_url, thumbnail_url"
          )
          .eq("company_id", companyId);
        const readiness = evaluatePostPhotoReadiness({
          post: postForReadiness,
          photos: (companyPhotos ?? []) as unknown as Parameters<
            typeof evaluatePostPhotoReadiness
          >[0]["photos"],
          companySlug: "tropical-battery",
        });
        if (readiness.blocksProduction) {
          throw new Error(`${readiness.label}: ${readiness.message}`);
        }
      }
    }

    const useProgrammaticV3Path =
      isVideo &&
      (isPhase3ControlledUatEnabled() ||
        Boolean((postRow as { video_storyboard?: unknown }).video_storyboard));

    if (isVideo && !useProgrammaticV3Path) {
      claimToken = makeGenerationClaimToken();
      const claim = await claimPostForGeneration({
        postId,
        companyId,
        fromStages: ["visual", "failed", "ideation"],
        claimToken,
      });
      if (!claim.claimed) {
        throw new Error(claim.reason);
      }
      logStep(postId, "claimed video generation slot");
    } else if (!isVideo) {
      logStep(postId, "updating pipeline stage to producing");
      const { data: claimedStill, error: producingError } = await admin
        .from("posts")
        .update({
          pipeline_stage: "producing",
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId)
        .in("pipeline_stage", ["visual", "failed", "ideation", "producing"])
        .select("id")
        .maybeSingle();

      if (producingError) {
        throw new Error(`Post update failed: ${producingError.message}`);
      }
      if (!claimedStill) {
        throw new Error(
          "Could not claim still production — another request may already be in progress."
        );
      }
    }

    let visualPrompt: string;
    if (imageOnly) {
      visualPrompt = (postRow.visual_prompt ?? "").trim();
      if (!visualPrompt) {
        throw new Error(
          "Image-only retry requires an existing visual_prompt; refusing Claude regeneration."
        );
      }
      logStep(postId, "reusing existing visual prompt (no Claude)");
    } else if (isVideo) {
      // Programmatic V3 uses posts.video_storyboard — no Veo prompt / paid video AI.
      visualPrompt =
        (postRow.visual_prompt ?? "").trim() ||
        `Programmatic video V3: ${concept.slice(0, 200)}`;
      logStep(postId, "using programmatic video storyboard path (no Veo)");
    } else {
      logStep(postId, "writing prompt");
      visualPrompt = await writeVisualPrompt({
        concept,
        contentType,
        brandConfig,
        standaloneBudget: context?.standaloneBudget,
        context: context ?? {
          companyId,
          postId,
          runId: undefined,
        },
      });
    }

    console.log(
      `[produceVisual] ${postId} - ${isVideo ? "video" : "image"} prompt:`,
      visualPrompt
    );

    if (contentType === "video") {
      const rawBoard =
        (postRow as { video_storyboard?: unknown }).video_storyboard ?? null;
      const explicitV3Selected =
        process.env.CREATIVE_VIDEO_ENGINE === "v3" ||
        postRow.creative_style === "motion_graphics_v3" ||
        (Boolean(rawBoard) &&
          typeof rawBoard === "object" &&
          (rawBoard as { engine?: string }).engine === "v3");

      if (!explicitV3Selected) {
        logStep(postId, "starting cinematic Kie.ai video production");
        try {
          if (!isVideoProductionEnabled()) {
            throw new Error(videoUnavailableMessage());
          }
          const { isPreviewDeployment, previewDeploymentBlockedMessage } =
            await import("@/lib/api/demo-mode");
          if (isPreviewDeployment()) {
            throw new Error(previewDeploymentBlockedMessage());
          }

          if (process.env.CINEMATIC_VIDEO_EXECUTION_MODE === "worker") {
            const {
              enqueueOrResumeCinematicVideoJob,
              triggerVideoWorkerBestEffort,
            } = await import("@/lib/video/cinematic/enqueue");
            const queued = await enqueueOrResumeCinematicVideoJob({
              postId,
              companyId,
              runId: (postRow as { run_id?: string | null }).run_id ?? null,
            });
            await admin
              .from("posts")
              .update({
                visual_prompt: visualPrompt,
                media_provider: "cinematic-kie",
                pipeline_stage: "producing",
                error_message: null,
                updated_at: new Date().toISOString(),
              })
              .eq("id", postId);
            if (claimToken) {
              await releaseGenerationClaim({
                postId,
                claimToken,
                pipelineStage: "producing",
                errorMessage: null,
              });
            }
            triggerVideoWorkerBestEffort();
            logStep(
              postId,
              `cinematic video job queued for dedicated worker (${queued.jobId})`
            );
            return;
          }

          const { executeCinematicVideoForPost } = await import(
            "@/lib/video/cinematic/runner"
          );
          await executeCinematicVideoForPost({ postId });
          if (claimToken) {
            await releaseGenerationClaim({
              postId,
              claimToken,
              pipelineStage: "ready",
              errorMessage: null,
            });
          }
          logStep(postId, "cinematic Kie.ai video ready");
          return;
        } catch (cinematicError) {
          // NEVER silently substitute V3 slideshow output when cinematic production fails.
          if (claimToken) {
            await releaseGenerationClaim({
              postId,
              claimToken,
              pipelineStage: "failed",
              errorMessage:
                cinematicError instanceof Error
                  ? cinematicError.message.slice(0, 500)
                  : "Cinematic video production failed.",
            });
          }
          throw cinematicError;
        }
      }

      logStep(postId, "starting explicitly selected programmatic video V3 render");
      try {
        let v3Board = rawBoard;
        if (!v3Board) {
          const { isPhase3ControlledUatEnabled } = await import(
            "@/lib/phase3-uat/controlled"
          );
          if (!isPhase3ControlledUatEnabled()) {
            throw new Error(
              "Video production requires posts.video_storyboard (V2 layers). Persist a validated storyboard before render — Veo/Creatomate are not used."
            );
          }
          // Concept-derived offline storyboard (no live Claude call).
          // Do not substitute demonstration profile ads for the approved concept.
          const { buildStoryboardFromMarketingConcept } = await import(
            "@/lib/video/programmatic/concept-storyboard"
          );
          const { catalogFromProductPhotos } = await import(
            "@/lib/video/programmatic/assets"
          );
          const { parseCreativeBrief } = await import("@/lib/creative/brief");
          const brief = parseCreativeBrief(
            (postRow as { creative_brief?: unknown }).creative_brief
          );

          // Inject confirmed featured_product_id into V3 asset catalog when present
          let videoCatalog:
            | import("@/lib/video/programmatic/assets").VideoAssetCatalog
            | undefined;
          let featuredProductAssetId: string | null = null;
          let featuredProductName: string | null = null;

          if (postRow.featured_product_id) {
            const { data: prodPhoto } = await admin
              .from("product_photos")
              .select(
                "id, name, sku, photo_url, optimized_url, optimized_storage_path, match_status, active"
              )
              .eq("id", postRow.featured_product_id)
              .maybeSingle();
            const { isPhase3ControlledUatAllowlistedSku } = await import(
              "@/lib/phase3-uat/product-allowlist"
            );
            const isVerifiedUsable =
              prodPhoto &&
              prodPhoto.match_status === "confirmed" &&
              (prodPhoto.active ||
                isPhase3ControlledUatAllowlistedSku(prodPhoto.sku));
            if (isVerifiedUsable) {
              const publicUrl = prodPhoto.optimized_url || prodPhoto.photo_url;
              videoCatalog = catalogFromProductPhotos([
                {
                  id: prodPhoto.id,
                  public_url: publicUrl,
                  sku: prodPhoto.sku,
                },
              ]);
              featuredProductAssetId = `product-${prodPhoto.id}`;
              featuredProductName = prodPhoto.name;
            }
          }

          const boardBuilt = buildStoryboardFromMarketingConcept({
            concept,
            caption: postRow.caption,
            headline: brief?.headline ?? null,
            supportingText: brief?.supporting_text ?? null,
            callToAction: brief?.call_to_action ?? null,
            catalog: videoCatalog,
            featuredProductAssetId,
            featuredProductName,
          });
          v3Board = boardBuilt;
          await admin
            .from("posts")
            .update({
              video_storyboard: boardBuilt as never,
              updated_at: new Date().toISOString(),
            })
            .eq("id", postId);
        }
        const board = storyboardV2Schema.parse(v3Board);
        const render = await requestProgrammaticVideoRender({
          postId,
          companyId,
          storyboard: board,
          // Production enablement still gated inside requestProgrammaticVideoRender.
        });
        if (render.status === "disabled") {
          throw new Error(videoUnavailableMessage());
        }
        if (render.status !== "ready" || !render.job?.outputPath) {
          throw new Error(render.message || "Programmatic video V3 render failed.");
        }

        const { uploadProgrammaticVideoArtifacts } = await import(
          "@/lib/video/programmatic/storage"
        );
        const uploaded = await uploadProgrammaticVideoArtifacts({
          companyId,
          postId,
          mp4Path: render.job.outputPath,
          thumbPath: render.job.thumbPath ?? null,
        });

        const { error: videoPersistError } = await admin
          .from("posts")
          .update({
            visual_prompt: visualPrompt,
            media_provider: "programmatic-video-v3",
            video_url: uploaded.videoUrl,
            image_url: uploaded.thumbUrl ?? postRow.image_url,
            video_storyboard: board as never,
            pipeline_stage: "ready",
            error_message: null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", postId);

        if (videoPersistError) {
          throw new Error(
            `Failed to persist V3 video outputs: ${videoPersistError.message}`
          );
        }

        if (claimToken) {
          await releaseGenerationClaim({
            postId,
            claimToken,
            pipelineStage: "ready",
            errorMessage: null,
          });
        }
        logStep(postId, "programmatic video V3 ready");
        return;
      } catch (videoError) {
        if (claimToken) {
          await releaseGenerationClaim({
            postId,
            claimToken,
            pipelineStage: "failed",
            errorMessage:
              videoError instanceof Error
                ? videoError.message.slice(0, 500)
                : "Video generation failed.",
          });
        }
        throw videoError;
      }
    }

    // Persist prompt before production so interrupted runs still record it.
    await admin
      .from("posts")
      .update({
        visual_prompt: visualPrompt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);

    const creativeBrief =
      parseCreativeBrief(postRow.creative_brief) ??
      (postRow.production_mode || postRow.creative_style || postRow.aspect_ratio
        ? parseCreativeBrief({
            production_mode: postRow.production_mode,
            creative_style: postRow.creative_style,
            aspect_ratio: postRow.aspect_ratio,
          })
        : null);

    const { data: companyRow } = await admin
      .from("companies")
      .select("name")
      .eq("id", companyId)
      .maybeSingle();

    if (isCarousel) {
      logStep(postId, "producing multi-slide carousel advertisement");
      const { brandPaletteFromConfig, fetchImageBuffer, fetchLogoBuffer } =
        await import("@/lib/creative/brand-palette");
      const { stripInternalUatMarkers } = await import(
        "@/lib/live-uat/isolation"
      );
      let productBuffer: Buffer | null = null;
      let productHasTransparency = true;
      if (postRow.featured_product_id) {
        const { data: product } = await admin
          .from("product_photos")
          .select(
            "photo_url, optimized_url, has_transparency, match_status, active"
          )
          .eq("id", postRow.featured_product_id)
          .maybeSingle();
        const url = product?.optimized_url || product?.photo_url;
        if (url && (product?.match_status === "confirmed" || product?.active)) {
          productBuffer = await fetchImageBuffer(url);
          productHasTransparency = Boolean(product?.has_transparency);
        }
      }
      const carousel = await produceCarouselAdvertisement({
        postId,
        companyId,
        concept: stripInternalUatMarkers(postRow.concept || concept),
        brandName: companyRow?.name ?? "Tropical Battery",
        primaryColor: brandConfig.primary_color ?? undefined,
        brand: brandPaletteFromConfig(brandConfig),
        logoBuffer: await fetchLogoBuffer(brandConfig.logo_url),
        productImageBuffer: productBuffer,
        productHasTransparency,
        creativeBrief,
        layoutId: creativeBrief?.layout_id ?? undefined,
      });      for (const warning of [
        ...(carousel.slidesTableUsed
          ? []
          : [
              "carousel_slides table unavailable — document + cover image persisted only",
            ]),
        ...carousel.qualityWarnings,
      ]) {
        console.warn(`[produceVisual] ${postId} -- ${warning}`);
      }
      await checkRunGate2Notification(postId);
      logStep(postId, "carousel completed");
      return;
    }

    logStep(postId, "producing still advertisement");

    const still = await produceStillAdvertisement({
      postId,
      companyId,
      concept: postRow.concept || concept,
      contentCategory: postRow.content_category,
      brandConfig,
      companyName: companyRow?.name ?? null,
      creativeBrief,
      featuredProductId: postRow.featured_product_id,
      runId: context?.runId ?? null,
      visualPrompt,
      generateFreeform: async ({ prompt, aspectRatio }) => {
        const { isLiveUatConcept } = await import("@/lib/live-uat/isolation");
        const generated = await generateImageFromPrompt({
          prompt,
          companyId,
          postId,
          runId: context?.runId ?? null,
          aspectRatio,
          usePremiumReference: false,
          liveUatBudget: isLiveUatConcept(postRow.concept),
        });
        return {
          imageUrl: generated.imageUrl,
          mediaProvider: generated.mediaProvider as
            | "flux-schnell"
            | "flux-kontext"
            | "flux"
            | "cloudflare-flux-schnell",
        };
      },
      generatePremiumReference: async ({
        prompt,
        inputImageUrl,
        aspectRatio,
      }) => {
        const generated = await generateImageFromPrompt({
          prompt,
          companyId,
          postId,
          runId: context?.runId ?? null,
          featuredProductUrl: inputImageUrl,
          aspectRatio,
          usePremiumReference: true,
          liveUatBudget: false,
        });
        return {
          imageUrl: generated.imageUrl,
          mediaProvider: generated.mediaProvider as
            | "flux-schnell"
            | "flux-kontext"
            | "flux"
            | "cloudflare-flux-schnell",
        };
      },
    });

    for (const warning of still.warnings) {
      console.warn(`[produceVisual] ${postId} -- ${warning}`);
    }

    if (
      still.mediaProvider === "template-composition" ||
      still.mediaProvider === "protected-composition" ||
      still.mediaProvider === "template-fallback"
    ) {
      await logCostEvent({
        companyId,
        runId: context?.runId ?? null,
        postId,
        provider: "composition",
        model: still.mediaProvider,
        stepName: "image_composition",
        estimatedCostUsd: estimateCompositionCost(
          still.productionMode === "protected_product"
            ? "protected_product"
            : "template_based"
        ),
      });
    }

    // Preserve prior fallback artwork URL until this successful upload replaces it
    // (still.imageUrl is the new object; we only clear error after success).
    logStep(postId, "marking post ready");
    const readyPayload = {
      image_url: still.imageUrl,
      visual_prompt: visualPrompt,
      media_provider: still.mediaProvider,
      pipeline_stage: "ready",
      error_message: null,
      updated_at: new Date().toISOString(),
      production_mode: still.productionMode,
      creative_style: still.creativeStyle,
      aspect_ratio: still.aspectRatio,
      ...(creativeBrief ? { creative_brief: creativeBrief } : {}),
    };

    let { error: readyError } = await admin
      .from("posts")
      .update(readyPayload)
      .eq("id", postId);

    if (
      readyError &&
      /creative_brief|production_mode|creative_style|aspect_ratio/i.test(
        readyError.message
      )
    ) {
      ({ error: readyError } = await admin
        .from("posts")
        .update({
          image_url: still.imageUrl,
          visual_prompt: visualPrompt,
          media_provider: still.mediaProvider,
          pipeline_stage: "ready",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId));
    }

    if (readyError) {
      throw new Error(`Post ready update failed: ${readyError.message}`);
    }

    await checkRunGate2Notification(postId);

    logStep(postId, "completed");
  } catch (error) {
    await markPostFailed(postId, error);
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export async function pollVideoCompletion(postId: string): Promise<void> {
  const admin = createAdminClient();

  const { data: post, error: postError } = await admin
    .from("posts")
    .select(
      "id, company_id, pipeline_stage, video_operation_id, video_url, caption, concept, platform, updated_at, created_at, media_provider"
    )
    .eq("id", postId)
    .single();

  if (postError || !post) {
    throw new Error(postError?.message ?? `Post ${postId} not found.`);
  }

  if (post.pipeline_stage !== "producing") {
    return;
  }

  // Never let legacy Veo/Creatomate polling touch programmatic V3, cinematic-kie
  // worker jobs, or Live UAT posts. Cinematic worker execution is tracked
  // authoritatively in ads.video_render_jobs and driven by /api/internal/video-worker.
  const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
  if (isLiveUatPost(post)) {
    return;
  }
  if (
    typeof post.media_provider === "string" &&
    (post.media_provider.includes("programmatic-video") ||
      post.media_provider === "cinematic-kie")
  ) {
    return;
  }

  // Defensive check: even if media_provider was not stamped yet, skip when an
  // authoritative cinematic-kie render job exists in ads.video_render_jobs.
  const { data: existingCinematicJob } = await (
    admin as unknown as {
      schema: (name: string) => {
        from: (table: string) => {
          select: (cols: string) => {
            eq: (col: string, val: string) => {
              eq: (col: string, val: string) => {
                limit: (n: number) => {
                  maybeSingle: () => Promise<{
                    data: { id: string } | null;
                  }>;
                };
              };
            };
          };
        };
      };
    }
  )
    .schema("ads")
    .from("video_render_jobs")
    .select("id")
    .eq("post_id", postId)
    .eq("engine", "cinematic-kie")
    .limit(1)
    .maybeSingle();

  if (existingCinematicJob) {
    return;
  }

  if (!post.video_operation_id || isGenerationClaimToken(post.video_operation_id)) {
    if (!isPastVideoKickoffGrace(post)) {
      return;
    }

    await markPostFailed(
      postId,
      isGenerationClaimToken(post.video_operation_id)
        ? "Video generation claim expired before a provider operation id was persisted (possible timeout). Explicit retry required."
        : VIDEO_NEVER_SUBMITTED_MESSAGE
    );
    return;
  }

  if (post.video_url) {
    await finalizeVideoWithCreatomate(postId, {
      video_url: post.video_url,
      company_id: post.company_id,
      caption: post.caption,
      concept: post.concept,
      platform: post.platform,
    });
    return;
  }

  try {
    const result = await checkVideoOperation({
      operationId: post.video_operation_id,
      companyId: post.company_id,
      postId,
    });

    if (!result.done) {
      return;
    }

    if (!result.videoUrl) {
      throw new Error("Video operation completed without output URL.");
    }

    const videoUrl = result.videoUrl;

    const { error: videoSaveError } = await admin
      .from("posts")
      .update({
        video_url: videoUrl,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);

    if (videoSaveError) {
      throw new Error(`Post video update failed: ${videoSaveError.message}`);
    }

    await finalizeVideoWithCreatomate(postId, {
      video_url: videoUrl,
      company_id: post.company_id,
      caption: post.caption,
      concept: post.concept,
      platform: post.platform,
    });
  } catch (error) {
    const errorMessage = sanitizeErrorMessage(error);
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: errorMessage,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export async function generateVisual(postId: string): Promise<void> {
  const admin = createAdminClient();

  const { data: post, error: postError } = await admin
    .from("posts")
    .select("id, company_id, concept, content_type")
    .eq("id", postId)
    .single();

  if (postError || !post) {
    throw new Error(postError?.message ?? `Post ${postId} not found.`);
  }

  const { data: brandConfig, error: brandError } = await admin
    .from("brand_configs")
    .select("*")
    .eq("company_id", post.company_id)
    .single();

  if (brandError || !brandConfig) {
    throw new Error(
      brandError?.message ?? `Brand config for post ${postId} not found.`
    );
  }

  await produceVisual({
    postId: post.id,
    companyId: post.company_id,
    concept: post.concept ?? "",
    contentType: normalizeContentType(post.content_type),
    brandConfig: brandConfig as BrandConfig,
  });
}
