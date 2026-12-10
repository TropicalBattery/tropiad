import { requireOperatorSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/response";
import { loadCampaignProgress } from "@/lib/agents/campaign-progress";
import { createWeeklyRun } from "@/lib/agents/run-processor";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { isTransientNetworkError } from "@/lib/supabase/resilience";

/** Accept campaign jobs promptly — heavy stages run via /campaign/process (300s). */
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST() {
  const auth = await requireOperatorSession();
  if (!auth.ok) {
    return auth.response;
  }

  // Single-client mode: ignore URL slug; always run Tropical Battery.
  const companyId = getSingleCompanyId();

  try {
    const { runId, created, statusBefore } = await createWeeklyRun(companyId);
    const progress = await loadCampaignProgress(runId);
    if (!progress) {
      return apiError("Campaign run was created but could not be loaded.", 500);
    }

    const alreadyTerminal = progress.terminal;
    const canProcess = progress.needsProcessing;

    return apiSuccess({
      runId,
      status: progress.status,
      created,
      statusBefore,
      accepted: true,
      advanced: false,
      ideationRan: false,
      alreadyTerminal,
      canProcess,
      progress,
      message: alreadyTerminal
        ? progress.message
        : canProcess
          ? "Campaign accepted. Processing stages will continue in the background panel."
          : progress.message,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to start campaign.";
    return apiError(message, isTransientNetworkError(error) ? 503 : 500);
  }
}
