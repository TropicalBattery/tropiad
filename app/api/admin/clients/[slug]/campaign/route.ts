import { format, startOfWeek } from "date-fns";

import { requireOperatorSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/response";
import { loadCampaignProgress } from "@/lib/agents/campaign-progress";
import {
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
} from "@/lib/phase3-uat/controlled";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";

export const dynamic = "force-dynamic";

function currentWeekStart(): string {
  return format(startOfWeek(new Date(), { weekStartsOn: 1 }), "yyyy-MM-dd");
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
            .select("id, week_start, status, created_at, updated_at")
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
      return apiSuccess({ runs: runs ?? [] });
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
