import type { TrendBrief } from "@/lib/agents/types";
import {
  DEFAULT_SELECTION_PRIORITY,
  isIsoExpired,
  type OverstockPolicyConfig,
} from "@/lib/overstock/config";
import {
  evaluateSkuDuplicateStatus,
  type loadDuplicateCheckInputs,
} from "@/lib/overstock/duplicates";

export type DuplicateCheckInputs = Awaited<
  ReturnType<typeof loadDuplicateCheckInputs>
>;
import {
  evaluateInventoryAndOfferValidation,
  type InventoryValidationSnapshot,
} from "@/lib/overstock/validation";
import { parseStoredOverstockAiReview } from "@/lib/overstock/ai-review-types";
import { parseCampaignStrategy } from "@/lib/queries/overstock";

export const ADD_TO_CURRENT_STALE_CLAIM_MS = 10 * 60 * 1000;

export type AddToCurrentRequest = {
  confirmed?: boolean;
  recommendationId?: string;
  selectionId?: string;
  sku?: string;
  cooldownOverrideReason?: string;
  promotionId?: string;
};

export type AddToCurrentRun = {
  id: string;
  week_start: string;
  status: string;
  trend_brief: unknown;
};

export type AddToCurrentPost = {
  id: string;
  concept?: string | null;
  overstock_sku?: string | null;
  overstock_selection_id?: string | null;
  gate1_status?: string;
  gate2_status?: string;
  pipeline_stage?: string;
  archived_at?: string | null;
  creative_brief?: Record<string, unknown> | null;
};

export type AddToCurrentSelectionRow = {
  id: string;
  skus: string[];
  status: string;
  source_type?: string;
  source_recommendation_id?: string | null;
  campaign_strategy?: unknown;
  ai_review?: unknown;
  inventory_snapshot?: unknown;
  promotion_id?: string | null;
  opportunity_score?: number | null;
  analysis_generated_at?: string | null;
  created_at?: string;
  claimed_by_run_id?: string | null;
  claimed_at?: string | null;
  consumed_by_run_id?: string | null;
};

export type AddToCurrentDeps = {
  companyId: string;
  operatorEmail: string | null;
  policy: OverstockPolicyConfig;
  now?: () => Date;
  findCurrentActiveRun: () => Promise<AddToCurrentRun | null>;
  listRunPosts: (runId: string) => Promise<AddToCurrentPost[]>;
  getSelectionById: (id: string) => Promise<AddToCurrentSelectionRow | null>;
  listActiveClaimsForRun: (runId: string) => Promise<AddToCurrentSelectionRow[]>;
  loadDuplicateInputs: (
    companyId: string,
    cooldownDays: number
  ) => Promise<DuplicateCheckInputs>;
  loadLiveInventory: (sku: string) => Promise<InventoryValidationSnapshot | null>;
  /** Conditional atomic claim: returns true ONLY if row transitioned queued -> claimed. */
  atomicClaimExistingSelection: (params: {
    selectionId: string;
    runId: string;
    claimedAt: string;
  }) => Promise<boolean>;
  /** Insert an ephemeral claimed selection row for direct recommendation/SKU addition. */
  createEphemeralClaimedSelection: (params: {
    sku: string;
    runId: string;
    claimedAt: string;
    opportunityScore: number | null;
    sourceRecommendationId: string | null;
    strategy: {
      campaign_angle: string;
      target_audience: string;
      customer_problem: string;
      narrative: string;
    } | null;
    inventorySnapshot: Record<string, unknown> | null;
    promotionId: string | null;
    operatorEmail: string | null;
  }) => Promise<{ id: string }>;
  releaseClaimToQueued: (selectionId: string) => Promise<void>;
  cancelEphemeralClaim: (selectionId: string) => Promise<void>;
  generateSingleConcept: (params: {
    companyId: string;
    runId: string;
    weekStart: string;
    trendBrief: TrendBrief;
    slot: {
      selectionId: string;
      slotIndex: number;
      sku: string;
      productName: string;
      sourceRecommendationId: string | null;
      strategy: {
        campaign_angle: string;
        target_audience: string;
        customer_problem: string;
        narrative: string;
      } | null;
      inventorySnapshot: Record<string, unknown> | null;
      promotionId: string | null;
    };
    existingConceptSummaries: string[];
  }) => Promise<{
    postRow: Record<string, unknown>;
    featuredProductId: string | null;
    hasConfirmedPhoto: boolean;
  }>;
  insertPost: (postRow: Record<string, unknown>) => Promise<AddToCurrentPost>;
  markSelectionConsumed: (params: {
    selectionId: string;
    runId: string;
    consumedAt: string;
    sourceRecommendationId: string | null;
  }) => Promise<void>;
};

export type AddToCurrentOutcome =
  | {
      ok: true;
      httpStatus: 200 | 201;
      data: {
        post: AddToCurrentPost;
        runId: string;
        weekStart: string;
        selectionId: string;
        hasConfirmedPhoto: boolean;
        idempotent?: boolean;
        message: string;
      };
    }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      meta?: Record<string, unknown>;
    };

// Per-run in-process serialization mutex to eliminate single-instance concurrent races.
const runLocks = new Map<string, Promise<void>>();

async function withRunSerialization<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = runLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  runLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (runLocks.get(key) === chained) {
      runLocks.delete(key);
    }
  }
}

export function parsePersistedTrendBrief(rawBrief: unknown): TrendBrief | null {
  const parsedBriefObj =
    typeof rawBrief === "string"
      ? (() => {
          try {
            return JSON.parse(rawBrief) as Record<string, unknown>;
          } catch {
            return null;
          }
        })()
      : rawBrief && typeof rawBrief === "object" && !Array.isArray(rawBrief)
        ? (rawBrief as Record<string, unknown>)
        : null;

  if (
    parsedBriefObj &&
    typeof parsedBriefObj.generated_at === "string" &&
    typeof parsedBriefObj.industry === "string" &&
    typeof parsedBriefObj.raw_text === "string" &&
    typeof parsedBriefObj.fallback_used === "boolean" &&
    Array.isArray(parsedBriefObj.angles)
  ) {
    return parsedBriefObj as TrendBrief;
  }
  return null;
}

export async function executeAddToCurrentCampaign(
  body: AddToCurrentRequest,
  deps: AddToCurrentDeps
): Promise<AddToCurrentOutcome> {
  if (body.confirmed !== true) {
    return {
      ok: false,
      httpStatus: 400,
      error:
        "Explicit operator confirmation is required before generating an additional paid campaign concept.",
      meta: { code: "confirmation_required" },
    };
  }

  const currentRun = await deps.findCurrentActiveRun();
  if (!currentRun) {
    return {
      ok: false,
      httpStatus: 409,
      error:
        "No generated active campaign is available for this week. Use 'Queue for next campaign' instead.",
      meta: { code: "no_active_campaign" },
    };
  }

  const trendBrief = parsePersistedTrendBrief(currentRun.trend_brief);
  if (!trendBrief) {
    return {
      ok: false,
      httpStatus: 409,
      error:
        "Current campaign does not have persisted trend research. Use 'Queue for next campaign' instead.",
      meta: { code: "missing_trend_brief" },
    };
  }

  // Serialize per-(company, run) inside this runtime so rapid double-clicks
  // or simultaneous adds cannot race past duplicate or weekly cap checks.
  return withRunSerialization(
    `${deps.companyId}:${currentRun.id}`,
    async (): Promise<AddToCurrentOutcome> => {
      const nowDate = deps.now ? deps.now() : new Date();
      const nowMs = nowDate.getTime();
      const nowIso = nowDate.toISOString();

      const currentRunPosts = await deps.listRunPosts(currentRun.id);
      const activeCurrentPosts = currentRunPosts.filter(
        (p) =>
          !p.archived_at &&
          p.pipeline_stage !== "rejected" &&
          p.gate1_status !== "rejected" &&
          p.gate2_status !== "rejected"
      );
      const existingOverstockPosts = activeCurrentPosts.filter((p) =>
        Boolean(p.overstock_sku)
      );

      // Resolve source item (pre-existing queued selection, recommendation, or direct SKU)
      let sku = (body.sku ?? "").trim();
      let productName = "";
      let existingQueuedSelectionId: string | null = null;
      let sourceRecommendationId: string | null = null;
      let strategy: {
        campaign_angle: string;
        target_audience: string;
        customer_problem: string;
        narrative: string;
      } | null = null;
      let inventorySnapshot: Record<string, unknown> | null = null;
      let promotionId: string | null = body.promotionId ?? null;
      let opportunityScore: number | null = null;

      if (body.selectionId) {
        const sel = await deps.getSelectionById(body.selectionId);
        if (!sel) {
          return {
            ok: false,
            httpStatus: 404,
            error: "Queued overstock selection not found.",
          };
        }

        // Idempotent replay: selection was already consumed into this run!
        if (
          sel.status === "consumed" &&
          sel.consumed_by_run_id === currentRun.id
        ) {
          const selSkuKey = (sel.skus[0] ?? "").trim().toUpperCase();
          const existingPost =
            activeCurrentPosts.find(
              (p) => p.overstock_selection_id === sel.id
            ) ??
            activeCurrentPosts.find(
              (p) => (p.overstock_sku ?? "").trim().toUpperCase() === selSkuKey
            );
          if (existingPost) {
            return {
              ok: true,
              httpStatus: 200,
              data: {
                post: existingPost,
                runId: currentRun.id,
                weekStart: currentRun.week_start,
                selectionId: sel.id,
                hasConfirmedPhoto: false,
                idempotent: true,
                message: `SKU ${sel.skus[0] ?? ""} was already added to campaign ${currentRun.week_start}. Returning existing concept without re-calling Claude.`,
              },
            };
          }
        }

        if (sel.status === "claimed") {
          return {
            ok: false,
            httpStatus: 409,
            error:
              "This overstock selection is already being added to a campaign. Please wait a moment and refresh.",
            meta: { code: "already_in_progress" },
          };
        }

        if (sel.status !== "queued") {
          return {
            ok: false,
            httpStatus: 409,
            error: `Selection is '${sel.status}' and cannot be added to the current campaign.`,
          };
        }

        existingQueuedSelectionId = sel.id;
        sku = (Array.isArray(sel.skus) ? sel.skus[0] : "")?.trim() ?? "";
        sourceRecommendationId = sel.source_recommendation_id ?? null;
        strategy = parseCampaignStrategy(sel.campaign_strategy);
        inventorySnapshot =
          sel.inventory_snapshot && typeof sel.inventory_snapshot === "object"
            ? (sel.inventory_snapshot as Record<string, unknown>)
            : null;
        productName =
          typeof inventorySnapshot?.product_name === "string"
            ? inventorySnapshot.product_name
            : "";
        promotionId = promotionId ?? sel.promotion_id ?? null;
        opportunityScore = sel.opportunity_score ?? null;
      } else if (body.recommendationId) {
        const rec = await deps.getSelectionById(body.recommendationId);
        if (!rec) {
          return {
            ok: false,
            httpStatus: 404,
            error: "Overstock recommendation not found.",
          };
        }
        if (
          isIsoExpired(
            null,
            rec.analysis_generated_at ?? rec.created_at ?? null,
            deps.policy.recommendationValidityDays
          )
        ) {
          return {
            ok: false,
            httpStatus: 422,
            error: `Recommendation has expired (older than ${deps.policy.recommendationValidityDays} days). Re-run inventory analysis first.`,
          };
        }
        sku = (Array.isArray(rec.skus) ? rec.skus[0] : "")?.trim() ?? "";
        sourceRecommendationId = rec.id;
        const parsedAi = parseStoredOverstockAiReview(rec.ai_review);
        strategy = parsedAi
          ? {
              campaign_angle: parsedAi.campaign_angle,
              target_audience: parsedAi.target_audience,
              customer_problem: parsedAi.customer_problem,
              narrative: parsedAi.narrative,
            }
          : parseCampaignStrategy(rec.ai_review);
        inventorySnapshot =
          rec.inventory_snapshot && typeof rec.inventory_snapshot === "object"
            ? (rec.inventory_snapshot as Record<string, unknown>)
            : null;
        productName =
          typeof inventorySnapshot?.product_name === "string"
            ? inventorySnapshot.product_name
            : "";
        opportunityScore = rec.opportunity_score ?? null;
      }

      if (!sku) {
        return {
          ok: false,
          httpStatus: 400,
          error: "A valid SKU is required.",
        };
      }

      const skuKey = sku.toUpperCase();

      // Already in current campaign check (prevents duplicates & paid retries)
      const existingForSku = existingOverstockPosts.find(
        (p) => (p.overstock_sku ?? "").trim().toUpperCase() === skuKey
      );
      if (existingForSku) {
        return {
          ok: false,
          httpStatus: 409,
          error: `SKU ${sku} is already included in the current campaign (${currentRun.week_start}).`,
          meta: { code: "duplicate_sku", existingPostId: existingForSku.id },
        };
      }

      // Sweep stale claims (>10 min old) and inspect live active claims for this run
      const rawClaims = await deps.listActiveClaimsForRun(currentRun.id);
      const liveClaims: AddToCurrentSelectionRow[] = [];
      for (const claim of rawClaims) {
        const claimedAtMs = claim.claimed_at
          ? new Date(claim.claimed_at).getTime()
          : 0;
        const isStale =
          claimedAtMs > 0 && nowMs - claimedAtMs > ADD_TO_CURRENT_STALE_CLAIM_MS;
        if (isStale) {
          const snap =
            claim.inventory_snapshot &&
            typeof claim.inventory_snapshot === "object"
              ? (claim.inventory_snapshot as Record<string, unknown>)
              : null;
          if (snap?.__ephemeral_add_to_current === true) {
            await deps.cancelEphemeralClaim(claim.id);
          } else {
            await deps.releaseClaimToQueued(claim.id);
          }
          continue;
        }
        liveClaims.push(claim);
      }

      const activeClaimForSameSku = liveClaims.find((c) =>
        c.skus.some((s) => s.trim().toUpperCase() === skuKey)
      );
      if (activeClaimForSameSku) {
        return {
          ok: false,
          httpStatus: 409,
          error: `SKU ${sku} is already being added to the current campaign (${currentRun.week_start}).`,
          meta: { code: "already_in_progress" },
        };
      }

      if (
        existingOverstockPosts.length + liveClaims.length >=
        deps.policy.maxWeeklyOverstockConcepts
      ) {
        return {
          ok: false,
          httpStatus: 409,
          error: `Current campaign (${currentRun.week_start}) already has ${existingOverstockPosts.length + liveClaims.length}/${deps.policy.maxWeeklyOverstockConcepts} overstock concepts (weekly limit reached). Use 'Queue for next campaign' instead.`,
          meta: { code: "weekly_limit_reached" },
        };
      }

      // Duplicate & cooldown validation (excluding the selection being promoted)
      const dupInputs = await deps.loadDuplicateInputs(
        deps.companyId,
        deps.policy.repeatCooldownDays
      );
      const filteredSelections = existingQueuedSelectionId
        ? dupInputs.selections.filter((s) => s.id !== existingQueuedSelectionId)
        : dupInputs.selections;
      const dup = evaluateSkuDuplicateStatus({
        sku,
        existingSelections: filteredSelections,
        existingPosts: dupInputs.posts,
        cooldownDays: deps.policy.repeatCooldownDays,
        validityDays: deps.policy.recommendationValidityDays,
        isUat: false,
        overrideReason: body.cooldownOverrideReason ?? null,
      });
      if (dup.blocked) {
        return {
          ok: false,
          httpStatus: 409,
          error:
            dup.reason ??
            `SKU ${sku} is blocked by duplicate or cooldown rules.`,
          meta: {
            code:
              dup.kind === "recent_published_cooldown"
                ? "cooldown_blocked"
                : "duplicate_sku",
            overridable: dup.overridable,
          },
        };
      }

      // Live inventory validation
      const liveSnapshot = await deps.loadLiveInventory(sku);
      if (liveSnapshot?.productName && !productName) {
        productName = liveSnapshot.productName;
      }
      if (!inventorySnapshot && liveSnapshot) {
        inventorySnapshot = {
          sku: liveSnapshot.sku,
          product_name: liveSnapshot.productName,
          quantity_available: liveSnapshot.quantityAvailable,
          stock_position: liveSnapshot.stockPosition,
          months_of_cover: liveSnapshot.monthsOfCover,
        };
      }
      const invCheck = evaluateInventoryAndOfferValidation({
        checkpoint: "overstock_queueing",
        sku,
        isOverstockPost: true,
        inventory: liveSnapshot,
        maxStaleHours: deps.policy.inventoryMaxStaleHours,
      });
      if (invCheck.blocked) {
        return {
          ok: false,
          httpStatus: 422,
          error: invCheck.summary,
          meta: { code: "validation_failed" },
        };
      }

      // Acquire durable claim BEFORE calling Claude
      let activeSelectionId: string;
      const isEphemeralSelection = existingQueuedSelectionId === null;

      if (existingQueuedSelectionId) {
        const claimed = await deps.atomicClaimExistingSelection({
          selectionId: existingQueuedSelectionId,
          runId: currentRun.id,
          claimedAt: nowIso,
        });
        if (!claimed) {
          return {
            ok: false,
            httpStatus: 409,
            error:
              "This queued selection was already claimed by another request.",
            meta: { code: "already_in_progress" },
          };
        }
        activeSelectionId = existingQueuedSelectionId;
      } else {
        const created = await deps.createEphemeralClaimedSelection({
          sku,
          runId: currentRun.id,
          claimedAt: nowIso,
          opportunityScore,
          sourceRecommendationId,
          strategy,
          inventorySnapshot,
          promotionId,
          operatorEmail: deps.operatorEmail,
        });
        activeSelectionId = created.id;

        // Multi-instance DB race guard: verify our newly inserted claim won
        // for this SKU AND fits within the weekly cap before spending Claude credits.
        const claimsAfterInsert = (
          await deps.listActiveClaimsForRun(currentRun.id)
        ).sort((a, b) => {
          const timeCmp = (a.claimed_at ?? "").localeCompare(
            b.claimed_at ?? ""
          );
          return timeCmp !== 0 ? timeCmp : a.id.localeCompare(b.id);
        });

        const sameSkuClaims = claimsAfterInsert.filter((c) =>
          c.skus.some((s) => s.trim().toUpperCase() === skuKey)
        );
        const myPositionInAllClaims = claimsAfterInsert.findIndex(
          (c) => c.id === activeSelectionId
        );
        const lostSkuRace =
          sameSkuClaims.length > 1 && sameSkuClaims[0]?.id !== activeSelectionId;
        const exceededCapRace =
          myPositionInAllClaims >= 0 &&
          existingOverstockPosts.length + myPositionInAllClaims + 1 >
            deps.policy.maxWeeklyOverstockConcepts;

        if (lostSkuRace || exceededCapRace) {
          await deps.cancelEphemeralClaim(activeSelectionId);
          return {
            ok: false,
            httpStatus: 409,
            error: lostSkuRace
              ? `A concurrent request is already adding SKU ${sku} to campaign ${currentRun.week_start}.`
              : `Weekly overstock limit (${deps.policy.maxWeeklyOverstockConcepts}) reached by a concurrent addition.`,
            meta: {
              code: lostSkuRace ? "already_in_progress" : "weekly_limit_reached",
            },
          };
        }
      }

      try {
        const existingSummaries = activeCurrentPosts.map((p) => {
          const brief = p.creative_brief;
          const headline =
            typeof brief?.headline === "string" && brief.headline.trim()
              ? brief.headline.trim()
              : (p.concept ?? "").slice(0, 100);
          return headline;
        });

        const { postRow, hasConfirmedPhoto } = await deps.generateSingleConcept(
          {
            companyId: deps.companyId,
            runId: currentRun.id,
            weekStart: currentRun.week_start,
            trendBrief,
            slot: {
              selectionId: activeSelectionId,
              slotIndex: existingOverstockPosts.length,
              sku,
              productName,
              sourceRecommendationId,
              strategy,
              inventorySnapshot,
              promotionId,
            },
            existingConceptSummaries: existingSummaries,
          }
        );

        const insertedPost = await deps.insertPost(postRow);
        const consumedAt = (deps.now ? deps.now() : new Date()).toISOString();

        await deps.markSelectionConsumed({
          selectionId: activeSelectionId,
          runId: currentRun.id,
          consumedAt,
          sourceRecommendationId,
        });

        return {
          ok: true,
          httpStatus: 201,
          data: {
            post: insertedPost,
            runId: currentRun.id,
            weekStart: currentRun.week_start,
            selectionId: activeSelectionId,
            hasConfirmedPhoto,
            message: hasConfirmedPhoto
              ? `Added ${sku} concept to current campaign (${currentRun.week_start}) for Gate 1 review.`
              : `Added ${sku} concept to current campaign (${currentRun.week_start}) for Gate 1 review. Confirm and activate its product photograph before approving production.`,
          },
        };
      } catch (err) {
        // Clean failure recovery: restore pre-existing queued rows back to queued,
        // or cancel ephemeral rows so we never silently pollute Next Campaign Queue.
        if (isEphemeralSelection) {
          await deps.cancelEphemeralClaim(activeSelectionId);
        } else {
          await deps.releaseClaimToQueued(activeSelectionId);
        }

        const message =
          err instanceof Error
            ? err.message
            : "Failed to add overstock concept to current campaign.";
        return {
          ok: false,
          httpStatus: 500,
          error: message,
        };
      }
    }
  );
}

export { DEFAULT_SELECTION_PRIORITY };
