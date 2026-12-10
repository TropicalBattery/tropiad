import { createAdminClient } from "@/lib/supabase/admin";
import { LIVE_UAT_MARKER_VALIDATION } from "@/lib/live-uat/constants";
import { isLiveUatPost } from "@/lib/live-uat/isolation";
import {
  isControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
} from "@/lib/phase3-uat/controlled";

/**
 * Server-side: may this Live UAT–marked post be reviewed in Content Workspace?
 * Narrow exception — requires local PHASE3_CONTROLLED_UAT and the isolated
 * controlled campaign week. Publishing remains blocked separately.
 */
export async function isControlledWorkspaceUatPost(post: {
  concept?: string | null;
  pipeline_stage?: string | null;
  run_id?: string | null;
}): Promise<boolean> {
  if (!isPhase3ControlledUatEnabled()) return false;
  if (!isLiveUatPost(post)) return false;

  const concept = post.concept ?? "";
  // Only the Phase 3 validation marker — not Phase 2.3 Live UAT records.
  if (!concept.includes(LIVE_UAT_MARKER_VALIDATION)) {
    return false;
  }

  if (!post.run_id) {
    return false;
  }

  const admin = createAdminClient();
  const { data: run, error } = await admin
    .from("content_runs")
    .select("id, week_start, trend_brief")
    .eq("id", post.run_id)
    .maybeSingle();

  if (error || !run) return false;
  if (!isControlledUatWeekStart(run.week_start)) return false;

  const brief =
    run.trend_brief && typeof run.trend_brief === "object"
      ? (run.trend_brief as Record<string, unknown>)
      : null;
  if (brief?.phase3_controlled_uat !== true && brief?.live_uat !== true) {
    // Week isolation is sufficient for dedicated 2099-12-06 / 2099-12-13 UAT runs.
    return isControlledUatWeekStart(run.week_start);
  }

  return true;
}

/** User-facing copy when a non-controlled Live UAT post hits workspace APIs. */
export function liveUatWorkspaceBlockedMessage(action: string): string {
  return `This record cannot be ${action} in Content Workspace. It belongs to a separate Live UAT session outside the current controlled campaign.`;
}
