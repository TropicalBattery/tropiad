import { apiError, apiSuccess } from "@/lib/api/response";
import {
  demoAutomationPausedMessage,
  isDemoMode,
} from "@/lib/api/demo-mode";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { kickAdvanceRun } from "@/lib/agents/run-advancement";
import { composeVideo } from "@/lib/agents/video-composer";
import {
  isRetryableProductionPost,
  planProductionRetry,
} from "@/lib/approvals/production-status";
import {
  isVideoProductionEnabled,
  videoUnavailableMessage,
} from "@/lib/creative/capabilities";

/**
 * Hobby ceiling is 60s (legacy Hobby default is ~10s without this).
 * Note: Creatomate branding poll can exceed 60s (~300s worst case) — still a
 * known Hobby gap; Pro or off-request polling needed for long composes.
 */
export const maxDuration = 300;

type RouteContext = {
  params: { id: string };
};

export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const postId = params.id;
    const { admin: supabase, companyId, post } = access;

    if (!isRetryableProductionPost(post)) {
      return apiError("Post is not in a retryable failed production state.", 400);
    }

    if (post.content_type.trim().toLowerCase() === "video") {
      if (!isVideoProductionEnabled()) {
        return apiError(videoUnavailableMessage(), 403);
      }
      if (isDemoMode()) {
        return apiError(
          `Video retries are paused in demo mode. ${demoAutomationPausedMessage()}`,
          403
        );
      }
    }

    const plan = planProductionRetry(post);
    const now = new Date().toISOString();
    const nextAttempts = (post.media_generation_attempts ?? 0) + 1;

    if (plan.resumeBrandingOnly && post.video_url) {
      try {
        if (process.env.CREATOMATE_API_KEY) {
          if (isDemoMode()) {
            return apiError(
              `Video branding retries are paused in demo mode. ${demoAutomationPausedMessage()}`,
              403
            );
          }

          const brandedUrl = await composeVideo({
            videoUrl: post.video_url,
            postId: post.id,
            companyId: post.company_id,
            caption: post.caption ?? post.concept ?? "",
            platform: post.platform ?? "instagram",
          });

          const { data: brandedPost, error: brandedError } = await supabase
            .from("posts")
            .update({
              branded_video_url: brandedUrl,
              pipeline_stage: "ready",
              error_message: null,
              media_generation_attempts: nextAttempts,
              updated_at: now,
            })
            .eq("id", postId)
            .eq("pipeline_stage", "failed")
            .eq("company_id", companyId)
            .select("*")
            .maybeSingle();

          if (brandedError) {
            return apiError(brandedError.message, 500);
          }
          if (!brandedPost) {
            return apiError(
              "Post is no longer failed; another retry may be in progress.",
              409
            );
          }

          return apiSuccess({
            post: brandedPost,
            restartedFrom: "branding",
            message: "Video branding retried successfully.",
          });
        }

        const { data: readyPost, error: readyError } = await supabase
          .from("posts")
          .update({
            pipeline_stage: "ready",
            error_message: null,
            media_generation_attempts: nextAttempts,
            updated_at: now,
          })
          .eq("id", postId)
          .eq("pipeline_stage", "failed")
          .eq("company_id", companyId)
          .select("*")
          .maybeSingle();

        if (readyError) {
          return apiError(readyError.message, 500);
        }
        if (!readyPost) {
          return apiError(
            "Post is no longer failed; another retry may be in progress.",
            409
          );
        }

        return apiSuccess({
          post: readyPost,
          restartedFrom: "ready",
          message: "Post marked ready using existing video.",
        });
      } catch (brandError) {
        const message =
          brandError instanceof Error
            ? brandError.message
            : "Branding retry failed.";
        return apiError(message, 500);
      }
    }

    // When cinematic worker execution is enabled for a video post, use
    // ads.video_render_jobs as the authoritative execution record so retrying
    // never resets or duplicates an active render and always resumes from the
    // last persisted checkpoint (storyboard, refs, clips, narration).
    if (
      post.content_type.trim().toLowerCase() === "video" &&
      Boolean(post.caption) &&
      process.env.CINEMATIC_VIDEO_EXECUTION_MODE === "worker" &&
      !isDemoMode()
    ) {
      const {
        enqueueOrResumeCinematicVideoJob,
        triggerVideoWorkerBestEffort,
      } = await import("@/lib/video/cinematic/enqueue");
      const queued = await enqueueOrResumeCinematicVideoJob({
        postId,
        companyId,
        runId: post.run_id ?? null,
      });

      const { data: updatedPost, error: updateError } = await supabase
        .from("posts")
        .update({
          pipeline_stage: "producing",
          media_provider: "cinematic-kie",
          video_operation_id: null,
          error_message: null,
          media_generation_attempts: nextAttempts,
          updated_at: now,
        })
        .eq("id", postId)
        .eq("pipeline_stage", "failed")
        .eq("company_id", companyId)
        .select("*")
        .maybeSingle();

      if (updateError) {
        return apiError(updateError.message, 500);
      }

      if (!updatedPost) {
        return apiError(
          "Post is no longer failed; another retry may be in progress.",
          409
        );
      }

      triggerVideoWorkerBestEffort();

      return apiSuccess({
        post: updatedPost,
        jobId: queued.jobId,
        resumed: queued.resumed,
        restartedFrom: "producing",
        message:
          "Cinematic video retry queued for the dedicated worker from the last persisted checkpoint.",
        demoMode: false,
      });
    }

    const updatePayload: {
      pipeline_stage: string;
      error_message: null;
      media_generation_attempts: number;
      updated_at: string;
      video_operation_id?: string | null;
    } = {
      pipeline_stage: plan.pipeline_stage,
      error_message: null,
      media_generation_attempts: nextAttempts,
      updated_at: now,
    };

    if (plan.clearVideoOperationId) {
      updatePayload.video_operation_id = null;
    }

    const { data: updatedPost, error: updateError } = await supabase
      .from("posts")
      .update(updatePayload)
      .eq("id", postId)
      .eq("pipeline_stage", "failed")
      .eq("company_id", companyId)
      .select("*")
      .maybeSingle();

    if (updateError) {
      return apiError(updateError.message, 500);
    }

    if (!updatedPost) {
      return apiError(
        "Post is no longer failed; another retry may be in progress.",
        409
      );
    }

    if (updatedPost.run_id && !isDemoMode()) {
      kickAdvanceRun(updatedPost.run_id);
    }

    return apiSuccess({
      post: updatedPost,
      restartedFrom: plan.pipeline_stage,
      message: isDemoMode()
        ? `Production retry recorded. ${demoAutomationPausedMessage()}`
        : "Production retry started.",
      demoMode: isDemoMode(),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to retry production.";
    return apiError(message, 500);
  }
}
