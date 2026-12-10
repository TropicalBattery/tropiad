import { requireOperatorSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/response";
import { loadCampaignProgress } from "@/lib/agents/campaign-progress";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import {
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
  isPhase3WorkspaceUatVisible,
} from "@/lib/phase3-uat/controlled";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";

export const dynamic = "force-dynamic";

function currentWeekStart(): string {
  return getJamaicaWeekStartIso();
}

/**
 * Campaign progress for the active week (controlled UAT week when enabled).
 * Query: ?runId= optional explicit run.
 */
export async function GET(request: Request) {
  const auth = await requireOperatorSession();
  if (!auth.ok) {
    return auth.response;
  }

  const companyId = getSingleCompanyId();
  const url = new URL(request.url);
  const runIdParam = url.searchParams.get("runId");
  const listParam = url.searchParams.get("list");

  try {
    if (listParam === "true" || listParam === "1") {
      const admin = createAdminClient();
      const { data: runs, error: runsError } = await withSupabaseTransientRetry(
        async () =>
          await admin
            .from("content_runs")
            .select("id, week_start, status, trend_brief, created_at, updated_at")
            .eq("company_id", companyId)
            .order("week_start", { ascending: false })
            .limit(20),
        { label: "GET /campaign?list" }
      );
      if (runsError) {
        return apiError(
          runsError.message,
          isTransientNetworkError(runsError) ? 503 : 500
        );
      }
      const visibleRuns = filterVisibleContentRuns(runs ?? [], {
        showControlledUat: isPhase3WorkspaceUatVisible(),
      }).map(({ id, week_start, status, created_at, updated_at }) => ({
        id,
        week_start,
        status,
        created_at,
        updated_at,
      }));
      return apiSuccess({ runs: visibleRuns });
    }

    let runId = runIdParam;
    if (!runId) {
      const weekStart = isPhase3ControlledUatEnabled()
        ? getActiveControlledUatWeekStart()
        : currentWeekStart();
      const admin = createAdminClient();
      const { data, error } = await withSupabaseTransientRetry(
        async () =>
          await admin
            .from("content_runs")
            .select("id")
            .eq("company_id", companyId)
            .eq("week_start", weekStart)
            .maybeSingle(),
        { label: "GET /campaign.activeRun" }
      );
      if (error) {
        return apiError(
          error.message,
          isTransientNetworkError(error) ? 503 : 500
        );
      }
      if (!data) {
        return apiSuccess({ progress: null });
      }
      runId = data.id;
    }

    const progress = await loadCampaignProgress(runId);
    return apiSuccess({ progress });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load campaign progress.";
    return apiError(message, isTransientNetworkError(error) ? 503 : 500);
  }
}
