import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  buildProductionProgressSnapshot,
  type PostWithProductionState,
  type VideoRenderJobSnapshot,
} from "@/lib/production/progress";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
import {
  resolveCampaignCreditLimit,
  sumCampaignCommittedCredits,
} from "@/lib/video/cinematic/budget";
import type { CinematicJobMetrics } from "@/lib/video/cinematic/types";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: {
    id: string;
  };
};

type VideoJobRow = {
  id: string;
  state: string | null;
  engine: string | null;
  metrics: Record<string, unknown> | null;
  lease_token: string | null;
  lease_expires_at: string | null;
  error_message: string | null;
  attempt_count: number | null;
  updated_at: string | null;
  created_at: string | null;
};

/**
 * Read-only authoritative production progress for Content Workspace.
 *
 * - Never starts advanceRun, AI, or render jobs.
 * - Never silently swallows database errors into `{ job: null }` (which would
 *   reset UI progress to "Preparing storyboard"). Transient DB/network errors
 *   return HTTP 503 so the client retains its last known valid snapshot.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const { admin, post } = access;

    const { data: jobs, error: jobsError } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .schema("ads")
          .from("video_render_jobs")
          .select(
            "id, state, engine, metrics, lease_token, lease_expires_at, error_message, attempt_count, updated_at, created_at"
          )
          .eq("post_id", post.id)
          .order("created_at", { ascending: false })
          .limit(10),
      { label: `GET /production-progress.jobs(${post.id})` }
    );

    if (jobsError) {
      const transient = isTransientNetworkError(jobsError);
      return apiError(
        transient
          ? "Temporary database connection issue while loading production progress."
          : `Failed to load render job state: ${jobsError.message}`,
        transient ? 503 : 500
      );
    }

    let job: VideoRenderJobSnapshot | null = null;
    let engine: string | null = null;
    let metrics: Record<string, unknown> | null = null;
    let previousAttempts: Array<{
      id: string;
      state: string | null;
      engine: string | null;
      attemptCount: number | null;
      createdAt: string | null;
      updatedAt: string | null;
      errorMessage: string | null;
      actualKieCredits: number | null;
    }> = [];

    const rows = (jobs ?? []) as VideoJobRow[];
    if (rows.length > 0) {
      const row = rows[0];
      engine = row.engine ?? null;
      metrics = row.metrics ?? null;
      job = {
        id: row.id,
        state: row.state ?? null,
        engine: row.engine ?? null,
        leaseToken: row.lease_token ?? null,
        leaseExpiresAt: row.lease_expires_at ?? null,
        createdAt: row.created_at ?? null,
        updatedAt: row.updated_at ?? null,
        errorMessage: row.error_message ?? null,
        attemptCount: row.attempt_count ?? null,
      };
      previousAttempts = rows.slice(1).map((o) => {
        const exp = (
          o.metrics as { expenditure?: { actualKieCredits?: unknown } } | null
        )?.expenditure;
        return {
          id: o.id,
          state: o.state ?? null,
          engine: o.engine ?? null,
          attemptCount: o.attempt_count ?? null,
          createdAt: o.created_at ?? null,
          updatedAt: o.updated_at ?? null,
          errorMessage: o.error_message ?? null,
          actualKieCredits:
            typeof exp?.actualKieCredits === "number"
              ? exp.actualKieCredits
              : null,
        };
      });
    }

    // Authoritative status derived AFTER attaching latest persisted render job.
    const authoritativePost: PostWithProductionState = {
      ...post,
      latest_video_job: job,
    };
    const ux = deriveContentUxStatus(authoritativePost);

    // Campaign-level committed Kie.ai credits for accurate remaining-authorized reporting.
    const campaignLimit = resolveCampaignCreditLimit();
    let campaignCommittedCredits: number | null = null;
    if (post.content_type.trim().toLowerCase() === "video" && post.run_id) {
      const { data: runPosts } = await withSupabaseTransientRetry(
        async () =>
          await admin
            .schema("ads")
            .from("posts")
            .select("id")
            .eq("run_id", post.run_id!)
            .eq("content_type", "video"),
        { label: `GET /production-progress.runPosts(${post.run_id})` }
      );
      const runVideoPostIds = (runPosts ?? []).map((p) => (p as { id: string }).id);
      if (runVideoPostIds.length > 0) {
        const { data: runJobs } = await withSupabaseTransientRetry(
          async () =>
            await admin
              .schema("ads")
              .from("video_render_jobs")
              .select("metrics")
              .in("post_id", runVideoPostIds),
          { label: `GET /production-progress.runJobs(${post.run_id})` }
        );
        if (runJobs) {
          campaignCommittedCredits = sumCampaignCommittedCredits(
            runJobs.map(
              (r) =>
                ((r as { metrics?: Partial<CinematicJobMetrics> | null }).metrics ??
                  null)
            )
          );
        }
      }
    }

    const snapshot = buildProductionProgressSnapshot({
      contentType: post.content_type,
      pipelineStage: post.pipeline_stage,
      uxStatus: ux.status,
      caption: post.caption,
      imageUrl: post.image_url,
      videoUrl: post.video_url,
      brandedVideoUrl: post.branded_video_url,
      videoStoryboard: (post as { video_storyboard?: unknown }).video_storyboard,
      gate1Status: post.gate1_status,
      gate1ReviewedAt: post.gate1_reviewed_at,
      updatedAt: post.updated_at,
      errorMessage: post.error_message,
      job,
      engine,
      metrics,
      campaignLimit,
      campaignCommittedCredits,
    });

    return apiSuccess({
      snapshot,
      ux,
      job,
      engine,
      metrics,
      previousAttempts,
      readOnly: true,
    });
  } catch (error) {
    console.error("[production-progress] FATAL:", error);
    const transient = isTransientNetworkError(error);
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load production progress.";
    return apiError(message, transient ? 503 : 500);
  }
}
