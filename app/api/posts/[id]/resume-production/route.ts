import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import {
  isDemoMode,
  demoAutomationPausedMessage,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import {
  countEligibleProductionPosts,
  kickAdvanceRun,
} from "@/lib/agents/run-advancement";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  evaluateVideoJobLease,
  isVideoProductionStalled,
  type PostWithProductionState,
  type VideoRenderJobSnapshot,
} from "@/lib/production/progress";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RouteContext = {
  params: { id: string };
};

/**
 * Resume genuinely stalled/interrupted production for an approved concept
 * without resetting successful intermediate outputs.
 *
 * Server-side authority rules:
 * - NEVER accepts resume when production is actively running (active video
 *   render job with valid non-expired lease, or freshly queued job).
 * - NEVER starts a duplicate render job row or duplicate provider submission.
 * - Repeated clicks while active return HTTP 409 so competing timers cannot accumulate.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) return access.response;

    const { admin, post } = access;

    if (post.gate1_status !== "approved") {
      return apiError("Resume production requires Gate 1 approval.", 409);
    }

    if (
      ["ready", "published", "archived", "rejected"].includes(
        post.pipeline_stage
      )
    ) {
      return apiError("This creative is not awaiting production.", 409);
    }

    if (isPreviewDeployment()) {
      return apiError(previewDeploymentBlockedMessage(), 403);
    }

    if (isDemoMode()) {
      return apiSuccess({
        post,
        advanced: false,
        message: demoAutomationPausedMessage(),
        demoMode: true,
      });
    }

    if (!post.run_id) {
      if (
        post.overstock_sku &&
        !post.overstock_selection_id &&
        post.content_type.trim().toLowerCase() === "image"
      ) {
        const { resumeStandaloneAdvertisement } = await import(
          "@/lib/overstock/generate-ad-now"
        );
        const { createStandaloneGenerateDeps } = await import(
          "@/lib/overstock/standalone-deps"
        );
        const deps = await createStandaloneGenerateDeps({
          companyId: post.company_id,
          operatorEmail: null,
        });
        const recovered = await resumeStandaloneAdvertisement(post.id, deps);
        if (!recovered.ok) {
          return apiError(recovered.error, recovered.httpStatus, recovered.meta);
        }
        return apiSuccess({
          post: recovered.data.post,
          advanced: true,
          message: recovered.data.message,
        });
      }
      return apiError("Post is not attached to a campaign run.", 409);
    }

    // Load latest persisted render job to enforce authoritative lease/state guards.
    let latestJob: VideoRenderJobSnapshot | null = null;
    if (post.content_type.trim().toLowerCase() === "video") {
      const { data: jobs, error: jobsError } = await withSupabaseTransientRetry(
        async () =>
          await admin
            .schema("ads")
            .from("video_render_jobs")
            .select(
              "id, state, engine, lease_token, lease_expires_at, error_message, attempt_count, created_at, updated_at"
            )
            .eq("post_id", post.id)
            .order("created_at", { ascending: false })
            .limit(1),
        { label: `POST /resume-production.job(${post.id})` }
      );

      if (jobsError) {
        const transient = isTransientNetworkError(jobsError);
        return apiError(
          transient
            ? "Temporary database issue verifying active render job. Please retry."
            : jobsError.message,
          transient ? 503 : 500
        );
      }

      const row = (jobs ?? [])[0] as
        | {
            id?: string;
            state?: string | null;
            engine?: string | null;
            lease_token?: string | null;
            lease_expires_at?: string | null;
            error_message?: string | null;
            attempt_count?: number | null;
            created_at?: string | null;
            updated_at?: string | null;
          }
        | undefined;
      if (row) {
        latestJob = {
          id: row.id ?? null,
          state: row.state ?? null,
          engine: row.engine ?? null,
          leaseToken: row.lease_token ?? null,
          leaseExpiresAt: row.lease_expires_at ?? null,
          errorMessage: row.error_message ?? null,
          attemptCount: row.attempt_count ?? null,
          createdAt: row.created_at ?? null,
          updatedAt: row.updated_at ?? null,
        };
      }
    }

    const authoritativePost: PostWithProductionState = {
      ...post,
      latest_video_job: latestJob,
    };
    const ux = deriveContentUxStatus(authoritativePost);

    if (latestJob) {
      if (latestJob.state === "ready") {
        return apiError(
          "This video is already finished and ready for review.",
          409
        );
      }
      const lease = evaluateVideoJobLease(latestJob);
      if (lease.hasValidLease) {
        return apiError(
          "Production is actively running with a valid worker lease. Wait for the current stage to complete.",
          409
        );
      }
      if (lease.isQueuedFresh) {
        return apiError(
          "Production is already queued and awaiting pickup.",
          409
        );
      }
    }

    if (ux.status === "generating") {
      return apiError(
        "Production is currently active — resume is not needed.",
        409
      );
    }

    const stalled =
      Boolean(ux.stalled) ||
      isVideoProductionStalled({
        contentType: post.content_type,
        gate1Status: post.gate1_status,
        pipelineStage: post.pipeline_stage,
        caption: post.caption,
        gate1ReviewedAt: post.gate1_reviewed_at,
        updatedAt: post.updated_at,
        hasStoryboard: Boolean(
          (post as { video_storyboard?: unknown }).video_storyboard
        ),
        hasVideo: Boolean(post.video_url || post.branded_video_url),
        job: latestJob,
      });

    if (!stalled && ux.status === "waiting") {
      return apiError(
        "Production is queued and not stalled. Wait briefly before resuming.",
        409
      );
    }

    const eligibleBefore = await countEligibleProductionPosts(post.run_id);

    if (
      post.content_type.trim().toLowerCase() === "video" &&
      process.env.CINEMATIC_VIDEO_EXECUTION_MODE === "worker"
    ) {
      const {
        enqueueOrResumeCinematicVideoJob,
        triggerVideoWorkerBestEffort,
      } = await import("@/lib/video/cinematic/enqueue");
      const queued = await enqueueOrResumeCinematicVideoJob({
        postId: post.id,
        companyId: post.company_id,
        runId: post.run_id,
      });
      await admin
        .from("posts")
        .update({
          pipeline_stage: "producing",
          media_provider: "cinematic-kie",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", post.id);
      triggerVideoWorkerBestEffort();
      return apiSuccess({
        post: authoritativePost,
        advanced: true,
        stalled,
        eligibleBefore,
        jobId: queued.jobId,
        message:
          "Resume queued for the dedicated video worker from the last persisted checkpoint. Existing storyboard, images, clips, and narration will be reused.",
      });
    }

    kickAdvanceRun(post.run_id);

    return apiSuccess({
      post: authoritativePost,
      advanced: true,
      stalled,
      eligibleBefore,
      message:
        "Resume requested from the last persisted checkpoint. Existing storyboard, images, clips, and narration will be reused.",
    });
  } catch (error) {
    console.error("[resume-production] FATAL:", error);
    const transient = isTransientNetworkError(error);
    const message =
      error instanceof Error ? error.message : "Failed to resume production.";
    return apiError(message, transient ? 503 : 500);
  }
}
