/**
 * Dedicated off-Vercel Cinematic Video Production Worker.
 *
 * Why a dedicated worker?
 * - Vercel Serverless has 60s (Hobby) / 300s (Pro) timeouts, 50-250MB bundle limits,
 *   and ephemeral /tmp storage. Full cinematic video production runs:
 *     - Claude storyboard (~10-20s)
 *     - 4 Cloudflare reference images (~12s)
 *     - 4 sequential Kie.ai Seedance 720p clips (~120-200s async polling)
 *     - Local Kokoro ONNX 82M CPU synthesis (~30-45s, ~450MB RAM)
 *     - Sharp + FFmpeg 1080x1920 @ 30fps mastering (~90-140s, ~1.5GB RAM peak)
 * - This standalone worker polls ads.video_render_jobs (engine = 'cinematic-kie',
 *   state = 'pending' or expired lease) and executes them durably with atomic
 *   lease tokens and restart recovery.
 *
 * Run locally or in a lightweight container (Railway / Render / Fly.io, 2 vCPU / 4GB RAM):
 *   npx tsx scripts/cinematic-video-worker.ts
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  JobAlreadyLeasedError,
  LeaseLostError,
} from "@/lib/video/cinematic/pipeline";
import { executeCinematicVideoForPost } from "@/lib/video/cinematic/runner";
import { CINEMATIC_VIDEO_ENGINE } from "@/lib/video/cinematic/types";

const POLL_MS = Number(process.env.CINEMATIC_WORKER_POLL_MS ?? "10000") || 10000;
const RUN_ONCE = process.argv.includes("--once");

async function pollAndExecuteOne(): Promise<boolean> {
  const admin = createAdminClient();
  const untypedAdmin = admin as unknown as SupabaseClient;
  const nowIso = new Date().toISOString();

  // Claim either pending jobs or stale rendering jobs whose lease expired after a crash
  const { data: candidates, error } = await untypedAdmin
    .schema("ads")
    .from("video_render_jobs")
    .select("id, post_id, state, lease_expires_at")
    .eq("engine", CINEMATIC_VIDEO_ENGINE)
    .or(`state.eq.pending,and(state.eq.rendering,lease_expires_at.lt.${nowIso})`)
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) {
    console.error("[cinematic-worker] Query error:", error.message);
    return false;
  }
  const next = (
    candidates as Array<{ id: string; post_id: string; state: string }> | null
  )?.[0];
  if (!next) return false;

  console.log(
    `[cinematic-worker] Picking up job=${next.id} post=${next.post_id} (state=${next.state})`
  );
  try {
    const result = await executeCinematicVideoForPost({
      postId: next.post_id,
      jobId: next.id,
    });
    console.log(
      `[cinematic-worker] Completed job=${next.id} status=${result.status} kieCredits=${result.metrics.expenditure.actualKieCredits}`
    );
  } catch (err) {
    if (err instanceof JobAlreadyLeasedError || err instanceof LeaseLostError) {
      console.warn(
        `[cinematic-worker] Skipped job=${next.id}: ${err.message}`
      );
      return false;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[cinematic-worker] Failed job=${next.id}:`, msg);
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: msg.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", next.post_id);
  }
  return true;
}

async function main() {
  console.log(
    `[cinematic-worker] Starting (poll=${POLL_MS}ms, once=${RUN_ONCE})`
  );
  do {
    const processed = await pollAndExecuteOne();
    if (RUN_ONCE) break;
    if (!processed) {
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } while (true);
}

main().catch((err) => {
  console.error("[cinematic-worker] Fatal:", err);
  process.exit(1);
});
