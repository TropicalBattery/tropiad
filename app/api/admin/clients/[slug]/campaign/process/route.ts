import { requireOperatorSession } from "@/lib/auth/session";
import { apiError, apiSuccess } from "@/lib/api/response";
import { loadCampaignProgress } from "@/lib/agents/campaign-progress";
import { advanceRun } from "@/lib/agents/run-processor";
import {
  getStepStatus,
  reconcileOrphanedRunStep,
  RUN_LOCK_STALE_MS,
} from "@/lib/agents/run-steps";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
import { assertLiveUatBudget } from "@/lib/live-uat/budget";
import { isPhase3ControlledUatEnabled } from "@/lib/phase3-uat/controlled";

/**
 * One bounded campaign stage per request (trend OR ideation OR one production post).
 * 300s Vercel Pro ceiling gives >=60-120s cleanup headroom beyond Claude's 180s
 * request timeout so failures persist, locks release, and spend reconciles cleanly.
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

type Body = {
  runId?: string;
  /** Explicit operator approval to resume failed/stalled ideation using claude_retry budget. */
  authorizeIdeationRetry?: boolean;
  /** Explicit operator approval to retry an interrupted/failed trend research stage on the same run. */
  authorizeResearchRetry?: boolean;
};

export async function POST(request: Request) {
  const auth = await requireOperatorSession();
  if (!auth.ok) {
    return auth.response;
  }

  const companyId = getSingleCompanyId();

  let body: Body = {};
  try {
    body = (await request.json()) as Body;
  } catch {
    body = {};
  }

  if (!body.runId) {
    return apiError("runId is required.", 400);
  }

  try {
    const admin = createAdminClient();
    const { data: run, error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .select("id, company_id, status, trend_brief, locked_at, locked_by")
          .eq("id", body.runId!)
          .maybeSingle(),
      { label: "POST /campaign/process.loadRun" }
    );

    if (error) {
      return apiError(
        error.message,
        isTransientNetworkError(error) ? 503 : 500
      );
    }
    if (!run || run.company_id !== companyId) {
      return apiError("Campaign run not found.", 404);
    }

    if (run.status === "complete") {
      const progress = await loadCampaignProgress(run.id);
      return apiSuccess({
        advanced: false,
        progress,
        message: progress?.message ?? "Campaign is complete.",
      });
    }

    const before = await loadCampaignProgress(run.id);

    // Prevent concurrent duplicate requests or retries while a live worker holds a fresh lock.
    const hasFreshLock =
      Boolean(run.locked_at) &&
      Date.now() - Date.parse(run.locked_at!) < RUN_LOCK_STALE_MS;

    if (run.status === "pending" && hasFreshLock && !before?.orphanedStage) {
      if (body.authorizeIdeationRetry || body.authorizeResearchRetry) {
        return apiError(
          "Campaign stage is already actively processing.",
          409
        );
      }
      return apiSuccess({
        advanced: false,
        lockHeld: true,
        progress: before,
        message: before?.message ?? "Campaign processing is already active.",
      });
    }

    // Handle an orphaned running generation step on a still-pending run:
    // NEVER automatically issue a duplicate Claude call.
    if (run.status === "pending" && before?.orphanedStage) {
      const orphanedStep = await getStepStatus(run.id, before.orphanedStage);
      const retryAuthorizedForStage =
        (before.orphanedStage === "ideation" &&
          Boolean(body.authorizeIdeationRetry) &&
          before.canAuthorizeIdeationRetry) ||
        (before.orphanedStage === "trend_research" &&
          Boolean(body.authorizeResearchRetry) &&
          before.canAuthorizeResearchRetry);

      if (!retryAuthorizedForStage) {
        if (orphanedStep && orphanedStep.status === "running") {
          await reconcileOrphanedRunStep({
            runId: run.id,
            step: orphanedStep,
            reason: before.orphanReason ?? "lock_released_without_completion",
          });
        }
        const reconciledProgress = await loadCampaignProgress(run.id);
        return apiSuccess({
          advanced: false,
          progress: reconciledProgress,
          message:
            reconciledProgress?.message ??
            "Campaign stalled without an active worker. Authorize a retry to resume safely.",
          requiresAuthorization: true,
        });
      }

      if (
        before.orphanedStage === "ideation" &&
        isPhase3ControlledUatEnabled()
      ) {
        // Preflight only — does not consume. generateConcepts consumes on the paid call.
        assertLiveUatBudget(
          "claude_retry",
          "Phase 3 controlled UAT ideation retry preflight"
        );
      }

      // Transition the orphaned step cleanly to failed so startStep increments
      // attempt_count instead of creating a duplicate step row, then reopen to pending.
      if (orphanedStep && orphanedStep.status === "running") {
        await reconcileOrphanedRunStep({
          runId: run.id,
          step: orphanedStep,
          reason: before.orphanReason ?? "lock_released_without_completion",
        });
      }

      const { data: reopened, error: reopenError } =
        await withSupabaseTransientRetry(
          async () =>
            await admin
              .from("content_runs")
              .update({
                status: "pending",
                locked_at: null,
                locked_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq("id", run.id)
              .eq("status", "failed")
              .select("id")
              .maybeSingle(),
          { label: "POST /campaign/process.reopenOrphaned" }
        );

      if (reopenError) {
        return apiError(
          reopenError.message,
          isTransientNetworkError(reopenError) ? 503 : 500
        );
      }
      if (!reopened) {
        return apiError("Campaign retry is already in progress.", 409);
      }
    } else if (run.status === "failed") {
      const wantsIdeationRetry = Boolean(body.authorizeIdeationRetry);
      const wantsResearchRetry = Boolean(body.authorizeResearchRetry);

      if (!wantsIdeationRetry && !wantsResearchRetry) {
        return apiSuccess({
          advanced: false,
          progress: before,
          message:
            before?.message ??
            "Campaign failed. Authorize a retry to continue safely on this run.",
          requiresAuthorization: true,
        });
      }

      if (wantsIdeationRetry && !before?.canAuthorizeIdeationRetry) {
        return apiError(
          "This failed campaign cannot safely resume ideation (trend research incomplete or stage mismatch).",
          409
        );
      }

      if (wantsResearchRetry && !before?.canAuthorizeResearchRetry) {
        return apiError(
          "This failed campaign cannot retry trend research (research already completed or stage mismatch).",
          409
        );
      }

      if (wantsIdeationRetry && isPhase3ControlledUatEnabled()) {
        // Preflight only — does not consume. generateConcepts consumes on the paid call.
        assertLiveUatBudget(
          "claude_retry",
          "Phase 3 controlled UAT ideation retry preflight"
        );
      }

      // Atomic conditional reopen: prevents two simultaneous Retry clicks from
      // both reopening the same failed run and triggering duplicate Claude calls.
      const { data: reopened, error: reopenError } =
        await withSupabaseTransientRetry(
          async () =>
            await admin
              .from("content_runs")
              .update({
                status: "pending",
                locked_at: null,
                locked_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq("id", run.id)
              .eq("status", "failed")
              .select("id")
              .maybeSingle(),
          { label: "POST /campaign/process.reopenFailed" }
        );

      if (reopenError) {
        return apiError(
          reopenError.message,
          isTransientNetworkError(reopenError) ? 503 : 500
        );
      }
      if (!reopened) {
        return apiError("Campaign retry is already in progress.", 409);
      }
    } else if (before && !before.needsProcessing && before.terminal) {
      return apiSuccess({
        advanced: false,
        progress: before,
        message: before.message,
      });
    }

    const result = await advanceRun(run.id);
    const progress = await loadCampaignProgress(run.id);

    return apiSuccess({
      runId: result.runId,
      status: result.status,
      advanced: result.advanced,
      progress,
      message: progress?.message ?? `Campaign status: ${result.status}`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to process campaign stage.";
    return apiError(message, isTransientNetworkError(error) ? 503 : 500);
  }
}
