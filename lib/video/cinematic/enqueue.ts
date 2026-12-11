import type { SupabaseClient } from "@supabase/supabase-js";

import { isPreviewDeployment } from "@/lib/api/demo-mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveCampaignCreditLimit } from "@/lib/video/cinematic/budget";
import {
  CINEMATIC_ACTIVE_JOB_STATES,
  CINEMATIC_VIDEO_ENGINE,
  cinematicStoryboardSchema,
  createInitialCinematicMetrics,
  type CinematicJobMetrics,
  type CinematicStoryboard,
} from "@/lib/video/cinematic/types";

/**
 * Lightweight, native-dependency-free enqueue helper for cinematic video jobs.
 *
 * Kept separate from runner.ts / pipeline.ts so ordinary web & cron routes
 * (/api/posts/[id]/approve, /api/cron/advance-runs, /api/posts/[id]/resume-production)
 * can enqueue durable DB jobs without pulling FFmpeg, Kokoro, or ONNX into their
 * serverless bundles.
 *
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
    (CINEMATIC_ACTIVE_JOB_STATES as readonly string[]).includes(latest.state)
  ) {
    const parsedSb = cinematicStoryboardSchema.safeParse(latest.storyboard);
    return {
      jobId: latest.id,
      resumed: true,
      existingStoryboard: parsedSb.success ? parsedSb.data : null,
      existingMetrics: (latest.metrics as CinematicJobMetrics | null) ?? null,
    };
  }

  // Resume a failed cinematic job IN-PLACE so no duplicate job row is created,
  // campaign credit totals are never double-counted, and every persisted
  // checkpoint (storyboard, reference images, succeeded clips, narration) is reused.
  if (latest && latest.state === "failed") {
    const parsedSb = cinematicStoryboardSchema.safeParse(latest.storyboard);
    const existingMetrics =
      latest.metrics &&
      typeof latest.metrics === "object" &&
      (latest.metrics as { engine?: string }).engine === CINEMATIC_VIDEO_ENGINE
        ? ({
            ...(latest.metrics as CinematicJobMetrics),
            stage: "queued",
            lastError: null,
            budget: {
              ...(latest.metrics as CinematicJobMetrics).budget,
              ...(params.retryAuthorized
                ? {
                    retryAuthorized: true,
                    retryAuthorizedAt: new Date().toISOString(),
                    retryAuthorizedBy: params.retryAuthorizedBy ?? null,
                  }
                : {}),
            },
            updatedAt: new Date().toISOString(),
          } as CinematicJobMetrics)
        : createInitialCinematicMetrics({
            runId: params.runId ?? null,
            retryAuthorized: params.retryAuthorized,
            retryAuthorizedBy: params.retryAuthorizedBy,
            campaignCreditLimit: resolveCampaignCreditLimit(),
          });

    const { error: reopenErr } = await admin
      .schema("ads")
      .from("video_render_jobs")
      .update({
        state: "pending",
        error_message: null,
        lease_token: null,
        lease_expires_at: null,
        metrics: existingMetrics as never,
        updated_at: new Date().toISOString(),
      })
      .eq("id", latest.id)
      .eq("state", "failed");

    if (!reopenErr) {
      return {
        jobId: latest.id,
        resumed: true,
        existingStoryboard: parsedSb.success ? parsedSb.data : null,
        existingMetrics,
      };
    }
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
      .in("state", [...CINEMATIC_ACTIVE_JOB_STATES])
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
 * Best-effort non-blocking nudge to the dedicated authenticated video worker
 * route (/api/internal/video-worker) so newly queued jobs begin promptly.
 *
 * Production reliability NEVER depends on this nudge: the job is already
 * persisted in ads.video_render_jobs and picked up by Vercel Cron (* * * * *).
 */
export function triggerVideoWorkerBestEffort(): void {
  if (isPreviewDeployment()) return;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!appUrl || !cronSecret) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  void fetch(`${appUrl}/api/internal/video-worker`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${cronSecret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ trigger: "enqueue" }),
    signal: controller.signal,
  })
    .catch(() => {
      // Expected when the route is long-running or aborts after dispatch;
      // Vercel Cron guarantees durable pickup from ads.video_render_jobs.
    })
    .finally(() => clearTimeout(timeout));
}
