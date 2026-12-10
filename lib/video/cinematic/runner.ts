import fs from "fs";
import path from "path";
import type { SupabaseClient } from "@supabase/supabase-js";

import { parseCreativeBrief } from "@/lib/creative/brief";
import { validatePostAtCheckpoint } from "@/lib/overstock/validation";
import { isPhase3ControlledUatAllowlistedSku } from "@/lib/phase3-uat/product-allowlist";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Post, Promotion } from "@/lib/supabase/types";
import {
  claimVideoRenderJob,
  finishVideoRenderJob,
  renewVideoRenderJob,
} from "@/lib/video/programmatic/db-jobs";
import {
  LeaseLostError,
  runCinematicVideoPipeline,
  sumCampaignCommittedCredits,
  type CinematicArtifactStore,
  type CinematicJobRepository,
  type CinematicPipelineDeps,
  type RunCinematicPipelineResult,
} from "@/lib/video/cinematic/pipeline";
import { withTransientRetry } from "@/lib/supabase/resilience";
import type {
  CinematicProductContext,
  CinematicPromotionContext,
} from "@/lib/video/cinematic/storyboard";
import {
  CINEMATIC_VIDEO_ENGINE,
  cinematicStoryboardSchema,
  createInitialCinematicMetrics,
  type CinematicJobMetrics,
  type CinematicStoryboard,
} from "@/lib/video/cinematic/types";
import { resolveCampaignCreditLimit } from "@/lib/video/cinematic/budget";

const BUCKET = "post-media";

export function createSupabaseArtifactStore(): CinematicArtifactStore {
  const admin = createAdminClient();
  return {
    async uploadFile({ storagePath, localPath, contentType }) {
      const buf = fs.readFileSync(localPath);
      const { error } = await admin.storage.from(BUCKET).upload(storagePath, buf, {
        contentType,
        upsert: true,
      });
      if (error) {
        throw new Error(`Storage upload failed (${storagePath}): ${error.message}`);
      }
      const { data } = admin.storage.from(BUCKET).getPublicUrl(storagePath);
      return { publicUrl: data.publicUrl, storagePath };
    },
    async downloadFile(storagePath, localPath) {
      const { data, error } = await admin.storage
        .from(BUCKET)
        .download(storagePath);
      if (error || !data) return false;
      const buf = Buffer.from(await data.arrayBuffer());
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, buf);
      return true;
    },
  };
}

export function createSupabaseCinematicJobRepo(
  companyId: string
): CinematicJobRepository {
  const admin = createAdminClient();
  const untypedAdmin = admin as unknown as SupabaseClient;
  return {
    async getCampaignCommittedCredits(runId) {
      if (!runId) return 0;
      const { data: runPosts } = await admin
        .from("posts")
        .select("id")
        .eq("company_id", companyId)
        .eq("run_id", runId);
      const postIds = (runPosts ?? []).map((p) => p.id);
      if (postIds.length === 0) return 0;

      const { data: jobs } = await untypedAdmin
        .schema("ads")
        .from("video_render_jobs")
        .select("metrics")
        .in("post_id", postIds)
        .eq("engine", CINEMATIC_VIDEO_ENGINE);

      const rows = (jobs ?? []) as Array<{ metrics?: unknown }>;
      return sumCampaignCommittedCredits(
        rows.map((j) => j.metrics as Partial<CinematicJobMetrics> | null)
      );
    },

    async renewLease({ jobId, leaseToken, leaseSeconds = 300 }) {
      const renewed = await withTransientRetry(
        () => renewVideoRenderJob(untypedAdmin, jobId, leaseToken, leaseSeconds),
        { label: `renewLease(${jobId})` }
      );
      return Boolean(renewed);
    },

    async saveProgress({ jobId, leaseToken, metrics, storyboard, errorMessage }) {
      const renewed = await withTransientRetry(
        () => renewVideoRenderJob(untypedAdmin, jobId, leaseToken, 300),
        { label: `saveProgress.renew(${jobId})` }
      );
      if (!renewed) {
        throw new LeaseLostError(jobId, leaseToken);
      }

      const patch: Record<string, unknown> = {
        metrics,
        error_message: errorMessage ?? null,
        updated_at: new Date().toISOString(),
      };
      if (storyboard) {
        patch.storyboard = storyboard;
      }
      const { data: updatedRows, error: updateError } = await untypedAdmin
        .schema("ads")
        .from("video_render_jobs")
        .update(patch)
        .eq("id", jobId)
        .eq("lease_token", leaseToken)
        .select("id");

      if (updateError) {
        throw new Error(
          `Failed saving render job progress (${jobId}): ${updateError.message}`
        );
      }
      if (!updatedRows || updatedRows.length === 0) {
        throw new LeaseLostError(jobId, leaseToken);
      }
    },

    async finishJob({
      jobId,
      leaseToken,
      state,
      metrics,
      outputStoragePath,
      thumbStoragePath,
      errorMessage,
    }) {
      await finishVideoRenderJob(untypedAdmin, {
        jobId,
        leaseToken,
        state,
        outputStoragePath: outputStoragePath ?? null,
        thumbStoragePath: thumbStoragePath ?? null,
        errorMessage: errorMessage ?? null,
        metrics: metrics as unknown as Record<string, unknown>,
      });
    },
  };
}

/**
 * Enqueue (or resume) a durable cinematic video job for a post.
 * Respects ads.video_render_jobs's partial unique index (one active job per post)
 * so concurrent approvals or duplicate requests can never create duplicate spend.
 */
export async function enqueueOrResumeCinematicVideoJob(params: {
  postId: string;
  companyId: string;
  runId?: string | null;
  retryAuthorized?: boolean;
  retryAuthorizedBy?: string | null;
}): Promise<{
  jobId: string;
  resumed: boolean;
  existingStoryboard: CinematicStoryboard | null;
  existingMetrics: CinematicJobMetrics | null;
}> {
  const admin = createAdminClient() as unknown as SupabaseClient;

  // Check for an existing active/failed cinematic job on this post to resume without re-charging
  const { data: existingJobs } = await admin
    .schema("ads")
    .from("video_render_jobs")
    .select("*")
    .eq("post_id", params.postId)
    .eq("engine", CINEMATIC_VIDEO_ENGINE)
    .order("created_at", { ascending: false })
    .limit(1);

  const latest = existingJobs?.[0] as
    | {
        id: string;
        state: string;
        storyboard: unknown;
        metrics: unknown;
      }
    | undefined;

  if (
    latest &&
    (latest.state === "pending" ||
      latest.state === "rendering" ||
      latest.state === "validating" ||
      latest.state === "uploading")
  ) {
    const parsedSb = cinematicStoryboardSchema.safeParse(latest.storyboard);
    return {
      jobId: latest.id,
      resumed: true,
      existingStoryboard: parsedSb.success ? parsedSb.data : null,
      existingMetrics: (latest.metrics as CinematicJobMetrics | null) ?? null,
    };
  }

  const carryStoryboard =
    latest && cinematicStoryboardSchema.safeParse(latest.storyboard).success
      ? cinematicStoryboardSchema.parse(latest.storyboard)
      : null;
  const previousMetrics =
    latest &&
    latest.metrics &&
    typeof latest.metrics === "object" &&
    (latest.metrics as { engine?: string }).engine === CINEMATIC_VIDEO_ENGINE
      ? (latest.metrics as CinematicJobMetrics)
      : null;

  // When creating a new revision job after a completed cinematic job, preserve
  // clip storage paths for zero-credit footage reuse while zeroing the NEW
  // job's own expenditure counters so campaign sums never double-count.
  const carryMetrics: CinematicJobMetrics = previousMetrics
    ? latest?.state === "ready"
      ? {
          ...previousMetrics,
          stage: "queued",
          expenditure: {
            ...previousMetrics.expenditure,
            estimatedKieCredits: 0,
            reservedKieCredits: 0,
            actualKieCredits: 0,
            balanceBefore: null,
            balanceAfter: null,
            claudeUsd: 0,
            cloudflareNeurons: 0,
          },
          clips: previousMetrics.clips.map((c) => ({
            ...c,
            creditsReserved: 0,
            creditsConsumed: 0,
          })),
          artifacts: {
            ...previousMetrics.artifacts,
            reusedFootageFromJobId: latest.id,
          },
          lastError: null,
          updatedAt: new Date().toISOString(),
        }
      : previousMetrics
    : createInitialCinematicMetrics({
        runId: params.runId ?? null,
        retryAuthorized: params.retryAuthorized,
        retryAuthorizedBy: params.retryAuthorizedBy,
        campaignCreditLimit: resolveCampaignCreditLimit(),
      });

  const { data: inserted, error } = await admin
    .schema("ads")
    .from("video_render_jobs")
    .insert({
      post_id: params.postId,
      company_id: params.companyId,
      state: "pending",
      storyboard: (carryStoryboard ?? { engine: CINEMATIC_VIDEO_ENGINE }) as never,
      engine: CINEMATIC_VIDEO_ENGINE,
      metrics: carryMetrics as never,
      attempt_count: 0,
      lease_expires_at: null,
      lease_token: null,
    })
    .select("id")
    .single();

  if (error || !inserted) {
    // Handle concurrent insert race cleanly via one_active_per_post partial index
    const { data: activeRow } = await admin
      .schema("ads")
      .from("video_render_jobs")
      .select("id, storyboard, metrics")
      .eq("post_id", params.postId)
      .in("state", ["pending", "rendering", "validating", "uploading"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (activeRow) {
      const parsedSb = cinematicStoryboardSchema.safeParse(activeRow.storyboard);
      return {
        jobId: activeRow.id,
        resumed: true,
        existingStoryboard: parsedSb.success ? parsedSb.data : null,
        existingMetrics: (activeRow.metrics as CinematicJobMetrics | null) ?? null,
      };
    }
    throw new Error(
      `Failed to enqueue cinematic video job: ${error?.message ?? "unknown error"}`
    );
  }

  return {
    jobId: inserted.id,
    resumed: Boolean(carryStoryboard),
    existingStoryboard: carryStoryboard,
    existingMetrics: carryMetrics,
  };
}

/**
 * Execute cinematic video production for a post end-to-end inside a claimed
 * durable video_render_jobs lease, persisting outputs back to ads.posts.
 */
export async function executeCinematicVideoForPost(params: {
  postId: string;
  jobId?: string;
  retryAuthorized?: boolean;
  retryAuthorizedBy?: string | null;
  deps?: Partial<CinematicPipelineDeps>;
}): Promise<RunCinematicPipelineResult> {
  const admin = createAdminClient();

  const { data: postRow, error: postErr } = await admin
    .from("posts")
    .select("*")
    .eq("id", params.postId)
    .single();
  if (postErr || !postRow) {
    throw new Error(`Post ${params.postId} not found.`);
  }
  const post = postRow as Post & {
    overstock_sku?: string | null;
    overstock_inventory_snapshot?: {
      sku?: string;
      product_name?: string;
      quantity_available?: number;
    } | null;
    overstock_strategy?: {
      campaign_angle?: string;
      target_audience?: string;
    } | null;
    promotion_id?: string | null;
    advertised_price?: number | null;
  };

  // Fail-closed inventory & promotion checkpoint validation before spending any credits
  const checkpoint = await validatePostAtCheckpoint({
    post,
    checkpoint: "creative_production",
    persistHold: true,
  });
  if (checkpoint.blocked) {
    throw new Error(
      `Cinematic video blocked by inventory/promotion validation: ${checkpoint.summary}`
    );
  }

  const { data: company } = await admin
    .from("companies")
    .select("name")
    .eq("id", post.company_id)
    .maybeSingle();

  // Resolve confirmed authentic product photograph (never substitute unconfirmed photos!)
  let product: CinematicProductContext | null = null;
  let productImageBuffer: Buffer | null = null;
  if (post.featured_product_id) {
    const { data: photo } = await admin
      .from("product_photos")
      .select("id, name, sku, photo_url, optimized_url, match_status, active")
      .eq("id", post.featured_product_id)
      .maybeSingle();

    const usable =
      photo &&
      photo.match_status === "confirmed" &&
      (photo.active || isPhase3ControlledUatAllowlistedSku(photo.sku));

    if (usable && photo.sku) {
      const photoUrl = photo.optimized_url || photo.photo_url;
      const brief = parseCreativeBrief(post.creative_brief);
      const specs = Array.isArray(brief?.verified_product_facts)
        ? brief.verified_product_facts.slice(0, 4)
        : [photo.name];
      product = {
        sku: photo.sku,
        name: photo.name,
        photoUrl,
        verifiedSpecs: specs,
        quantityAvailable: post.overstock_inventory_snapshot?.quantity_available ?? null,
      };
      if (photoUrl) {
        const res = await fetch(photoUrl);
        if (res.ok) {
          productImageBuffer = Buffer.from(await res.arrayBuffer());
        }
      }
    }
  }

  // Resolve linked approved promotion if present
  let promotion: CinematicPromotionContext | null = null;
  if (post.promotion_id) {
    const { data: promoRow } = await admin
      .from("promotions")
      .select("*")
      .eq("id", post.promotion_id)
      .maybeSingle();
    if (promoRow) {
      const pr = promoRow as Promotion & {
        approved_price?: number | null;
        conditions?: string | null;
        valid_from?: string | null;
        valid_until?: string | null;
      };
      promotion = {
        title: pr.title,
        approvedPriceJmd:
          post.advertised_price != null
            ? Number(post.advertised_price)
            : pr.approved_price != null
              ? Number(pr.approved_price)
              : null,
        conditions: pr.conditions ?? null,
        validFrom: pr.valid_from ?? pr.start_date ?? null,
        validUntil: pr.valid_until ?? pr.end_date ?? null,
      };
    }
  }

  // Enqueue or resume durable job & claim atomic lease
  const queued = params.jobId
    ? {
        jobId: params.jobId,
        resumed: true,
        existingStoryboard: null as CinematicStoryboard | null,
        existingMetrics: null as CinematicJobMetrics | null,
      }
    : await enqueueOrResumeCinematicVideoJob({
        postId: post.id,
        companyId: post.company_id,
        runId: post.run_id,
        retryAuthorized: params.retryAuthorized,
        retryAuthorizedBy: params.retryAuthorizedBy,
      });

  const claimed = await claimVideoRenderJob(
    admin as unknown as SupabaseClient,
    queued.jobId,
    300
  );
  if (!claimed) {
    throw new Error(
      `Cinematic video job ${queued.jobId} is already leased by another worker; preventing duplicate execution.`
    );
  }

  const claimedStoryboard = cinematicStoryboardSchema.safeParse(
    claimed.job.storyboard
  );
  const existingStoryboard = claimedStoryboard.success
    ? claimedStoryboard.data
    : queued.existingStoryboard;
  const existingMetrics =
    claimed.job.metrics &&
    (claimed.job.metrics as { engine?: string }).engine === CINEMATIC_VIDEO_ENGINE
      ? (claimed.job.metrics as unknown as CinematicJobMetrics)
      : queued.existingMetrics;

  const brief = parseCreativeBrief(post.creative_brief);
  const cleanConcept = (post.concept ?? "")
    .replace(/^__PHASE24_VAL_UAT__\s*/i, "")
    .trim();

  // Preserve previous video outputs durably inside job metrics (storage objects
  // at previous paths like v3-*.mp4 are never deleted or overwritten).
  const mergedMetrics: CinematicJobMetrics | null = existingMetrics
    ? {
        ...existingMetrics,
        artifacts: {
          ...existingMetrics.artifacts,
          previousOutputs: [
            ...(existingMetrics.artifacts.previousOutputs ?? []),
            ...(post.video_url
              ? [
                  {
                    mediaProvider: post.media_provider ?? null,
                    videoUrl: post.video_url,
                    imageUrl: post.image_url ?? null,
                    preservedAt: new Date().toISOString(),
                  },
                ]
              : []),
          ].filter(
            (item, idx, arr) =>
              arr.findIndex((x) => x.videoUrl === item.videoUrl) === idx
          ),
        },
      }
    : null;

  // Reflect active cinematic production on ads.posts without setting
  // pipeline_stage='producing' (which legacy Veo video-poll inspects).
  await admin
    .from("posts")
    .update({
      media_provider: CINEMATIC_VIDEO_ENGINE,
      pipeline_stage: "visual",
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", post.id);

  let result: RunCinematicPipelineResult;
  try {
    result = await runCinematicVideoPipeline(
      {
        jobId: claimed.job.id,
        leaseToken: claimed.leaseToken,
        postId: post.id,
        companyId: post.company_id,
        companyName: company?.name ?? "Tropical Battery",
        runId: post.run_id,
        platform: post.platform,
        concept: cleanConcept,
        caption: post.caption,
        contentCategory: post.content_category,
        headline: brief?.headline ?? null,
        supportingText: brief?.supporting_text ?? null,
        callToAction: brief?.call_to_action ?? null,
        campaignAngle: post.overstock_strategy?.campaign_angle ?? null,
        targetAudience:
          post.overstock_strategy?.target_audience ??
          brief?.target_audience ??
          null,
        editFeedback: post.edit_feedback,
        isOverstock: Boolean(
          post.overstock_sku || post.overstock_recommendation_id
        ),
        product,
        productImageBuffer,
        promotion,
        existingStoryboard,
        existingMetrics: mergedMetrics,
        retryAuthorized: params.retryAuthorized,
        retryAuthorizedBy: params.retryAuthorizedBy,
      },
      {
        artifactStore: depsOrDefault(
          params.deps?.artifactStore,
          createSupabaseArtifactStore
        ),
        jobRepo: depsOrDefault(params.deps?.jobRepo, () =>
          createSupabaseCinematicJobRepo(post.company_id)
        ),
        claudeInvoker: params.deps?.claudeInvoker,
        referenceProvider: params.deps?.referenceProvider,
        kieProvider: params.deps?.kieProvider,
        voiceoverProvider: params.deps?.voiceoverProvider,
        musicTrack: params.deps?.musicTrack,
        assembler: params.deps?.assembler,
        pollIntervalMs: params.deps?.pollIntervalMs,
        maxPollAttempts: params.deps?.maxPollAttempts,
      }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Cinematic video production failed.";
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: msg.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", post.id);
    throw err;
  }

  if (result.status !== "ready" || !result.videoUrl) {
    const msg = result.errorMessage ?? "Cinematic video production failed.";
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: msg.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", post.id);
    throw new Error(msg);
  }

  // Persist completed commercial outputs back to ads.posts and return to Gate 2 review
  const { error: persistErr } = await admin
    .from("posts")
    .update({
      media_provider: CINEMATIC_VIDEO_ENGINE,
      video_url: result.videoUrl,
      image_url: result.thumbUrl ?? post.image_url,
      video_storyboard: result.storyboard as never,
      pipeline_stage: "ready",
      gate2_status: "pending",
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", post.id);

  if (persistErr) {
    throw new Error(
      `Failed to attach completed cinematic video to post: ${persistErr.message}`
    );
  }

  return result;
}

function depsOrDefault<T>(provided: T | undefined, factory: () => T): T {
  return provided ?? factory();
}
