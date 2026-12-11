import { getSessionUser } from "@/lib/auth/session";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import {
  demoAutomationPausedMessage,
  isDemoMode,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { apiError, apiSuccess } from "@/lib/api/response";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { generateSingleOverstockConceptForRun } from "@/lib/agents/copywriter";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import {
  DEFAULT_SELECTION_PRIORITY,
  executeAddToCurrentCampaign,
  type AddToCurrentPost,
  type AddToCurrentRequest,
  type AddToCurrentSelectionRow,
} from "@/lib/overstock/add-to-current-campaign";
import { loadOverstockPolicyConfig } from "@/lib/overstock/config";
import { loadDuplicateCheckInputs } from "@/lib/overstock/duplicates";
import { loadLiveInventoryValidationSnapshot } from "@/lib/overstock/validation";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Generate ONLY 1 additional approved overstock concept for the current active
 * weekly campaign and place it into Gate 1 review.
 *
 * Protected by per-run serialization, atomic conditional claiming, DB-level
 * multi-instance claim race verification, idempotent replay handling, weekly
 * cap enforcement, duplicate/cooldown rules, live inventory validation, clean
 * failure recovery, and explicit operator confirmation before paid Claude spend.
 */
export async function POST(request: Request) {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  if (isPreviewDeployment()) {
    return apiError(previewDeploymentBlockedMessage(), 403);
  }
  if (isDemoMode()) {
    return apiError(demoAutomationPausedMessage(), 403);
  }

  let body: AddToCurrentRequest;
  try {
    body = (await request.json()) as AddToCurrentRequest;
  } catch {
    return apiError("Invalid JSON body.", 400);
  }

  const companyId = getSingleCompanyId();
  const admin = createAdminClient();
  const policy = await loadOverstockPolicyConfig();

  const outcome = await executeAddToCurrentCampaign(body, {
    companyId,
    operatorEmail: sessionUser.email ?? null,
    policy,
    findCurrentActiveRun: async () => {
      const { data: recentRuns, error: runsError } = await admin
        .from("content_runs")
        .select("id, week_start, status, trend_brief")
        .eq("company_id", companyId)
        .order("week_start", { ascending: false })
        .limit(20);
      if (runsError) {
        throw new Error(`Failed to load campaigns: ${runsError.message}`);
      }
      const visibleRuns = filterVisibleContentRuns(recentRuns ?? [], {
        showControlledUat: false,
      });
      return (
        visibleRuns.find((r) =>
          ["gate1_pending", "producing", "gate2_pending", "complete"].includes(
            r.status
          )
        ) ?? null
      );
    },
    listRunPosts: async (runId) => {
      const { data, error } = await admin
        .from("posts")
        .select(
          "id, concept, overstock_sku, overstock_selection_id, gate1_status, gate2_status, pipeline_stage, archived_at, creative_brief"
        )
        .eq("company_id", companyId)
        .eq("run_id", runId);
      if (error) {
        throw new Error(
          `Failed to inspect current campaign posts: ${error.message}`
        );
      }
      return (data ?? []) as AddToCurrentPost[];
    },
    getSelectionById: async (id) => {
      const { data } = await admin
        .from("overstock_selections")
        .select("*")
        .eq("id", id)
        .eq("company_id", companyId)
        .maybeSingle();
      return (data as AddToCurrentSelectionRow | null) ?? null;
    },
    listActiveClaimsForRun: async (runId) => {
      const { data } = await admin
        .from("overstock_selections")
        .select(
          "id, skus, status, source_type, inventory_snapshot, claimed_by_run_id, claimed_at"
        )
        .eq("company_id", companyId)
        .eq("status", "claimed")
        .eq("claimed_by_run_id", runId);
      return (data ?? []) as AddToCurrentSelectionRow[];
    },
    loadDuplicateInputs: loadDuplicateCheckInputs,
    loadLiveInventory: loadLiveInventoryValidationSnapshot,
    atomicClaimExistingSelection: async ({
      selectionId,
      runId,
      claimedAt,
    }) => {
      const { data, error } = await admin
        .from("overstock_selections")
        .update({
          status: "claimed",
          claimed_by_run_id: runId,
          claimed_at: claimedAt,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId)
        .eq("status", "queued")
        .select("id")
        .maybeSingle();
      if (error) {
        throw new Error(`Failed to claim selection: ${error.message}`);
      }
      return Boolean(data?.id);
    },
    createEphemeralClaimedSelection: async (params) => {
      const snapshotWithMarker = {
        ...(params.inventorySnapshot ?? {}),
        __ephemeral_add_to_current: true,
      };
      const { data, error } = await admin
        .from("overstock_selections")
        .insert({
          company_id: companyId,
          skus: [params.sku],
          post_count: 1,
          status: "claimed",
          source_type: "manual_queue",
          priority: DEFAULT_SELECTION_PRIORITY,
          opportunity_score: params.opportunityScore,
          source_recommendation_id: params.sourceRecommendationId,
          campaign_strategy: params.strategy,
          inventory_snapshot: snapshotWithMarker,
          claimed_by_run_id: params.runId,
          claimed_at: params.claimedAt,
          created_by_email: params.operatorEmail,
          promotion_id: params.promotionId,
        })
        .select("id")
        .single();
      if (error || !data) {
        throw new Error(
          error?.message ?? "Failed to record overstock selection claim."
        );
      }
      return { id: data.id };
    },
    releaseClaimToQueued: async (selectionId) => {
      await admin
        .from("overstock_selections")
        .update({
          status: "queued",
          claimed_by_run_id: null,
          claimed_at: null,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId);
    },
    cancelEphemeralClaim: async (selectionId) => {
      await admin
        .from("overstock_selections")
        .update({
          status: "cancelled",
          claimed_by_run_id: null,
          claimed_at: null,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId);
    },
    generateSingleConcept: generateSingleOverstockConceptForRun,
    insertPost: async (postRow) => {
      const { data, error } = await admin
        .from("posts")
        .insert(postRow as never)
        .select("*")
        .single();
      if (error || !data) {
        throw new Error(
          error?.message ?? "Failed to persist overstock concept."
        );
      }
      return data as AddToCurrentPost;
    },
    markSelectionConsumed: async ({
      selectionId,
      runId,
      consumedAt,
      sourceRecommendationId,
    }) => {
      await admin
        .from("overstock_selections")
        .update({
          status: "consumed",
          source_type: "manual_queue",
          consumed_at: consumedAt,
          consumed_by_run_id: runId,
          claimed_by_run_id: null,
          claimed_at: null,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId);

      if (sourceRecommendationId) {
        await admin
          .from("overstock_selections")
          .update({
            status: "approved",
            consumed_at: consumedAt,
            consumed_by_run_id: runId,
          })
          .eq("id", sourceRecommendationId)
          .eq("company_id", companyId);
      }
    },
  });

  if (!outcome.ok) {
    return apiError(outcome.error, outcome.httpStatus, outcome.meta);
  }
  return apiSuccess(outcome.data, outcome.httpStatus);
}
