import type { SupabaseClient } from "@supabase/supabase-js";

import {
  demoAutomationPausedMessage,
  isDemoMode,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { apiError, apiSuccess } from "@/lib/api/response";
import { isVideoProductionEnabled } from "@/lib/creative/capabilities";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  cleanupStaleCinematicTempDirs,
  JobAlreadyLeasedError,
  LeaseLostError,
} from "@/lib/video/cinematic/pipeline";
import { executeCinematicVideoForPost } from "@/lib/video/cinematic/runner";
import {
  CINEMATIC_IN_PROGRESS_JOB_STATES,
  CINEMATIC_VIDEO_ENGINE,
} from "@/lib/video/cinematic/types";

/**
 * Dedicated isolated cinematic video execution route (Vercel Pro + Fluid Compute).
 *
 * - 800s maxDuration is Generally Available on Vercel Pro with Fluid Compute
 *   (measured full commercial runtime: ~576s, with 224s headroom).
 * - If interrupted before completion, every completed clip & narration WAV is
 *   already checkpointed in Supabase Storage and ads.video_render_jobs; the
 *   next cron tick resumes cleanly with zero duplicate Kie.ai expenditure.
 * - Heavy native dependencies (ffmpeg-static, kokoro-js, onnxruntime-node,
 *   @huggingface/transformers, assets/audio) are traced ONLY into this route.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 800;

/**
 * Per-instance safety guard ONLY to prevent two concurrent Fluid Compute
 * invocations on the exact same container from sharing /tmp simultaneously.
 * Authoritative cross-instance concurrency and crash recovery are enforced
 * exclusively in Postgres (ads.video_render_jobs + claim_video_render_job).
 */
let instanceRenderActive = false;

function verifyWorkerAuth(request: Request): boolean {
  const authHeader = request.headers.get("authorization");
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret) && authHeader === `Bearer ${secret}`;
}

async function handleVideoWorker(request: Request) {
  if (!verifyWorkerAuth(request)) {
    return apiError("Unauthorized", 401);
  }

  if (isPreviewDeployment()) {
    return apiSuccess({
      skipped: true,
      previewBlocked: true,
      reason: "preview_deployment_blocked",
      message: previewDeploymentBlockedMessage(),
    });
  }

  if (isDemoMode()) {
    return apiSuccess({
      skipped: true,
      demoMode: true,
      reason: "demo_mode",
      message: demoAutomationPausedMessage(),
    });
  }

  if (!isVideoProductionEnabled()) {
    return apiSuccess({
      skipped: true,
      videoDisabled: true,
      reason: "video_disabled",
      message: "Video production disabled — worker skipped.",
    });
  }

  if (instanceRenderActive) {
    return apiSuccess({
      skipped: true,
      busy: true,
      reason: "instance_tmp_busy",
      message:
        "This serverless instance is already executing a video render; deferring to preserve /tmp storage.",
    });
  }

  const admin = createAdminClient();
  const untypedAdmin = admin as unknown as SupabaseClient;
  const nowIso = new Date().toISOString();

  // Database-level concurrency guard across all serverless instances:
  // Allow at most one active cinematic render at a time so concurrent Fluid Compute
  // invocations never exhaust shared /tmp storage or race on the 128-credit campaign ceiling.
  const { data: activeJobs, error: activeError } = await untypedAdmin
    .schema("ads")
    .from("video_render_jobs")
    .select("id, post_id, state, lease_expires_at")
    .eq("engine", CINEMATIC_VIDEO_ENGINE)
    .in("state", [...CINEMATIC_IN_PROGRESS_JOB_STATES])
    .gt("lease_expires_at", nowIso)
    .limit(1);

  if (activeError) {
    return apiError(activeError.message, 500);
  }

  if (activeJobs && activeJobs.length > 0) {
    const active = activeJobs[0] as {
      id: string;
      post_id: string;
      lease_expires_at: string | null;
    };
    return apiSuccess({
      skipped: true,
      busy: true,
      reason: "active_render_in_progress",
      activeJobId: active.id,
      activePostId: active.post_id,
      leaseExpiresAt: active.lease_expires_at,
    });
  }

  // Pick the oldest pending job or stale in-progress job whose lease expired after interruption
  const staleInProgressFilter = CINEMATIC_IN_PROGRESS_JOB_STATES.map(
    (s) => `and(state.eq.${s},lease_expires_at.lt.${nowIso})`
  ).join(",");
  const { data: candidates, error: candidateError } = await untypedAdmin
    .schema("ads")
    .from("video_render_jobs")
    .select("id, post_id, state, lease_expires_at")
    .eq("engine", CINEMATIC_VIDEO_ENGINE)
    .or(`state.eq.pending,${staleInProgressFilter}`)
    .order("created_at", { ascending: true })
    .limit(1);

  if (candidateError) {
    return apiError(candidateError.message, 500);
  }

  const next = (
    candidates as Array<{ id: string; post_id: string; state: string }> | null
  )?.[0];

  if (!next) {
    cleanupStaleCinematicTempDirs();
    return apiSuccess({
      processed: false,
      reason: "queue_empty",
    });
  }

  instanceRenderActive = true;
  try {
    cleanupStaleCinematicTempDirs();
    const result = await executeCinematicVideoForPost({
      postId: next.post_id,
      jobId: next.id,
    });

    return apiSuccess({
      processed: true,
      jobId: next.id,
      postId: next.post_id,
      status: result.status,
      kieCredits: result.metrics.expenditure.actualKieCredits,
      videoUrl: result.videoUrl,
    });
  } catch (err) {
    if (err instanceof JobAlreadyLeasedError || err instanceof LeaseLostError) {
      return apiSuccess({
        processed: false,
        skipped: true,
        reason: "already_leased",
        jobId: next.id,
        postId: next.post_id,
        message: err.message,
      });
    }

    const message =
      err instanceof Error ? err.message : "Cinematic video worker failed.";
    console.error(`[internal/video-worker] Failed job=${next.id}:`, message);
    return apiError(message, 500, {
      jobId: next.id,
      postId: next.post_id,
    });
  } finally {
    instanceRenderActive = false;
  }
}

export async function GET(request: Request) {
  return handleVideoWorker(request);
}

export async function POST(request: Request) {
  return handleVideoWorker(request);
}
