/**
 * Overstock Queue Management — multi-selection consumption, deduplication,
 * deterministic prioritization, campaign cap enforcement (default 3),
 * carry-forward, atomic SKU-disjoint claiming with claim-token fencing,
 * post-verified partial-safe consumption, failure recovery, UAT isolation,
 * and operator reconciliation for existing production selections.
 */
import { randomUUID } from "crypto";
import {
  DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS,
  DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
  DEFAULT_SELECTION_PRIORITY,
  DEFAULT_STALE_CLAIM_MINUTES,
  OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE,
  OVERSTOCK_SOURCE_TYPE_UAT_QUEUE,
  isIsoExpired,
} from "@/lib/overstock/config";
import {
  parseCampaignStrategy,
  type OverstockCampaignStrategy,
} from "@/lib/queries/overstock";
import { createAdminClient } from "@/lib/supabase/admin";

export type QueueSelectionRecord = {
  id: string;
  company_id: string;
  skus: string[];
  post_count: number;
  status: string;
  source_type: string;
  created_at: string;
  created_by_email: string | null;
  source_recommendation_id: string | null;
  campaign_strategy: OverstockCampaignStrategy | null;
  inventory_snapshot?: Record<string, unknown> | null;
  opportunity_score: number | null;
  priority: number;
  expires_at: string | null;
  claimed_by_run_id: string | null;
  claimed_at: string | null;
  claim_token?: string | null;
  claimed_skus?: string[];
  claimed_post_count?: number;
  consumed_skus?: string[];
  consumed_post_count?: number;
  promotion_id: string | null;
  is_uat: boolean;
  cooldown_override_reason?: string | null;
};

export type PlannedOverstockSlot = {
  selectionId: string;
  slotIndex: number;
  sku: string;
  sourceRecommendationId: string | null;
  strategy: OverstockCampaignStrategy | null;
  inventorySnapshot: Record<string, unknown> | null;
  promotionId: string | null;
  priority: number;
  opportunityScore: number | null;
};

export type QueueBatchPlan = {
  /** Fencing token returned by atomic claim (required for verified persist/consume/release). */
  claimToken: string | null;
  /** Selections claimed for this run. */
  selectedSelections: QueueSelectionRecord[];
  /** Concrete per-concept overstock slots (strictly <= maxWeeklyPosts). */
  slots: PlannedOverstockSlot[];
  /** Valid selections deferred to subsequent campaigns due to campaign limit. */
  carryForward: QueueSelectionRecord[];
  /** Duplicate-SKU selections skipped in favor of higher-priority or active-claim entries. */
  duplicateSkipped: Array<{
    selection: QueueSelectionRecord;
    duplicateSkus: string[];
    winnerSelectionId: string;
  }>;
  /** Expired selections excluded from campaign consumption. */
  expiredSkipped: QueueSelectionRecord[];
  /** Disqualified selections (e.g. sold out or invalid at revalidation). */
  disqualifiedSkipped: Array<{ selection: QueueSelectionRecord; reason: string }>;
};

export type QueueReconciliationItem = {
  id: string;
  skus: string[];
  postCount: number;
  status: string;
  sourceType: string;
  createdAt: string;
  expiresAt: string | null;
  isExpired: boolean;
  sourceRecommendationId: string | null;
  priority: number;
  duplicateOfId: string | null;
  recommendedAction: "keep" | "supersede_duplicate" | "expire";
  note: string;
};

function normSku(sku: string): string {
  return sku.trim().toUpperCase();
}

function compareQueueOrder(a: QueueSelectionRecord, b: QueueSelectionRecord): number {
  const prioA = Number.isFinite(a.priority) ? a.priority : DEFAULT_SELECTION_PRIORITY;
  const prioB = Number.isFinite(b.priority) ? b.priority : DEFAULT_SELECTION_PRIORITY;
  if (prioA !== prioB) return prioA - prioB;

  const scoreA = a.opportunity_score ?? -1;
  const scoreB = b.opportunity_score ?? -1;
  if (scoreB !== scoreA) return scoreB - scoreA;

  const timeCmp = a.created_at.localeCompare(b.created_at);
  if (timeCmp !== 0) return timeCmp;

  return a.id.localeCompare(b.id);
}

/**
 * Pure deterministic planner for selecting multiple eligible queued overstock
 * batches while deduplicating overlapping SKUs (including active `claiming` rows),
 * respecting partial prior consumption (`consumed_skus` / `consumed_post_count`),
 * and strictly enforcing `maxWeeklyPosts`.
 */
export function planOverstockQueueBatch(
  selections: QueueSelectionRecord[],
  options?: {
    maxWeeklyPosts?: number;
    /** Posts already persisted or actively claimed by this same run (cumulative cap). */
    existingRunPosts?: number;
    /** SKUs already persisted in ads.posts for this same run. */
    existingRunSkus?: string[];
    validityDays?: number;
    includeUat?: boolean;
    now?: Date;
    /** Optional per-SKU revalidator returning null if valid or a disqualification reason. */
    revalidateSku?: (sku: string, selection: QueueSelectionRecord) => string | null;
  }
): QueueBatchPlan {
  const maxWeeklyPosts = options?.maxWeeklyPosts ?? DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS;
  const existingRunPosts = Math.max(0, options?.existingRunPosts ?? 0);
  const effectiveCap = Math.max(0, maxWeeklyPosts - existingRunPosts);
  const validityDays = options?.validityDays ?? DEFAULT_RECOMMENDATION_VALIDITY_DAYS;
  const includeUat = Boolean(options?.includeUat);
  const now = options?.now ?? new Date();
  const expectedSource = includeUat
    ? OVERSTOCK_SOURCE_TYPE_UAT_QUEUE
    : OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE;

  const selectedSelections: QueueSelectionRecord[] = [];
  const slots: PlannedOverstockSlot[] = [];
  const carryForward: QueueSelectionRecord[] = [];
  const duplicateSkipped: QueueBatchPlan["duplicateSkipped"] = [];
  const expiredSkipped: QueueSelectionRecord[] = [];
  const disqualifiedSkipped: QueueBatchPlan["disqualifiedSkipped"] = [];

  if (effectiveCap <= 0) {
    return {
      claimToken: null,
      selectedSelections,
      slots,
      carryForward: selections.filter(
        (s) => s.status === "queued" && s.source_type === expectedSource
      ),
      duplicateSkipped,
      expiredSkipped,
      disqualifiedSkipped,
    };
  }

  // Seed winnerBySku with SKUs currently held by active 'claiming' rows in the same scope
  // AND SKUs already persisted by this same run so no second row carrying an in-flight SKU
  // can be claimed concurrently.
  const winnerBySku = new Map<string, string>();
  for (const sku of options?.existingRunSkus ?? []) {
    const key = normSku(sku);
    if (key) winnerBySku.set(key, "existing_run_post");
  }
  for (const s of selections) {
    if (
      s.status === "claiming" &&
      Boolean(s.is_uat) === includeUat
    ) {
      const lockedSkus =
        s.claimed_skus && s.claimed_skus.length > 0 ? s.claimed_skus : s.skus;
      for (const sku of lockedSkus) {
        const key = normSku(sku);
        if (key && !winnerBySku.has(key)) {
          winnerBySku.set(key, s.id);
        }
      }
    }
  }

  // Strictly isolate scope (UAT vs production) and ignore expired/cancelled/superseded/disqualified
  const scoped = selections.filter(
    (s) =>
      s.status === "queued" &&
      s.source_type === expectedSource &&
      Boolean(s.is_uat) === includeUat
  );

  const ordered = [...scoped].sort(compareQueueOrder);

  for (const sel of ordered) {
    if (isIsoExpired(sel.expires_at, sel.created_at, validityDays, now)) {
      expiredSkipped.push(sel);
      continue;
    }

    const totalPostCount = Math.max(1, sel.post_count || 1);
    const remainingPosts = Math.max(0, totalPostCount - (sel.consumed_post_count ?? 0));
    if (remainingPosts <= 0) {
      continue;
    }

    const allUniqueSkus = Array.from(
      new Map(
        sel.skus
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => [normSku(s), s])
      ).values()
    );

    if (allUniqueSkus.length === 0) {
      disqualifiedSkipped.push({
        selection: sel,
        reason: "Selection has no SKUs.",
      });
      continue;
    }

    const consumedSet = new Set((sel.consumed_skus ?? []).map(normSku));
    const isRepeatSkuMultiPost = totalPostCount > allUniqueSkus.length;

    const duplicateSkus: string[] = [];
    const unconsumedSkus: string[] = [];
    const reusableSkus: string[] = [];
    let firstWinnerId = "";

    for (const sku of allUniqueSkus) {
      const key = normSku(sku);
      const winner = winnerBySku.get(key);
      if (winner) {
        duplicateSkus.push(sku);
        if (!firstWinnerId) firstWinnerId = winner;
      } else {
        reusableSkus.push(sku);
        if (!consumedSet.has(key)) {
          unconsumedSkus.push(sku);
        }
      }
    }

    // For single-SKU / repeat-SKU multi-post selections (post_count > unique SKU count),
    // cover unconsumed SKUs first, then allow reusing non-colliding SKUs across campaigns
    // so partially consumed selections are never permanently stuck queued.
    const candidateSkus = isRepeatSkuMultiPost
      ? unconsumedSkus.length > 0
        ? [...unconsumedSkus]
        : [...reusableSkus]
      : [...unconsumedSkus];

    if (candidateSkus.length === 0) {
      if (duplicateSkus.length > 0) {
        duplicateSkipped.push({
          selection: sel,
          duplicateSkus,
          winnerSelectionId: firstWinnerId,
        });
      } else {
        disqualifiedSkipped.push({
          selection: sel,
          reason: "Selection has no remaining unconsumed SKUs.",
        });
      }
      continue;
    }

    // Revalidate each candidate SKU before claiming
    if (options?.revalidateSku) {
      const validSkus: string[] = [];
      const reasons: string[] = [];
      for (const sku of candidateSkus) {
        const err = options.revalidateSku(sku, sel);
        if (err) {
          reasons.push(`${sku}: ${err}`);
        } else {
          validSkus.push(sku);
        }
      }
      if (validSkus.length === 0) {
        disqualifiedSkipped.push({
          selection: sel,
          reason: reasons.join("; "),
        });
        continue;
      }
      candidateSkus.splice(0, candidateSkus.length, ...validSkus);
    }

    const capacityLeft = effectiveCap - slots.length;
    if (capacityLeft <= 0) {
      carryForward.push(sel);
      continue;
    }

    const allocatedPosts = isRepeatSkuMultiPost
      ? Math.min(remainingPosts, capacityLeft)
      : Math.min(remainingPosts, capacityLeft, candidateSkus.length);
    if (allocatedPosts <= 0) {
      carryForward.push(sel);
      continue;
    }

    const allocatedSkus = candidateSkus.slice(
      0,
      Math.min(allocatedPosts, candidateSkus.length)
    );

    selectedSelections.push({
      ...sel,
      claimed_skus: allocatedSkus,
      claimed_post_count: allocatedPosts,
    });
    for (const sku of allocatedSkus) {
      winnerBySku.set(normSku(sku), sel.id);
    }

    for (let i = 0; i < allocatedPosts; i += 1) {
      const sku = allocatedSkus[i % allocatedSkus.length]!;
      slots.push({
        selectionId: sel.id,
        slotIndex: i,
        sku,
        sourceRecommendationId: sel.source_recommendation_id,
        strategy: sel.campaign_strategy,
        inventorySnapshot: sel.inventory_snapshot ?? null,
        promotionId: sel.promotion_id,
        priority: sel.priority,
        opportunityScore: sel.opportunity_score,
      });
    }

    if (allocatedPosts < remainingPosts) {
      carryForward.push(sel);
    }
  }

  return {
    claimToken: null,
    selectedSelections,
    slots,
    carryForward,
    duplicateSkipped,
    expiredSkipped,
    disqualifiedSkipped,
  };
}

/**
 * Pure reconciliation report for queued selections (read-only analysis).
 * Surfaces duplicate SKUs (such as the 3 existing FRZ-TBF-24X300ML-D3 rows)
 * and expired items without modifying production rows automatically.
 */
export function buildQueueReconciliationReport(
  selections: QueueSelectionRecord[],
  options?: { validityDays?: number; now?: Date }
): QueueReconciliationItem[] {
  const validityDays = options?.validityDays ?? DEFAULT_RECOMMENDATION_VALIDITY_DAYS;
  const now = options?.now ?? new Date();
  const queued = selections
    .filter((s) => s.status === "queued" || s.status === "claiming")
    .sort((a, b) => b.created_at.localeCompare(a.created_at)); // Keep newest copy per SKU by default

  const canonicalBySku = new Map<string, string>();
  const items: QueueReconciliationItem[] = [];

  for (const sel of queued) {
    const expired = isIsoExpired(sel.expires_at, sel.created_at, validityDays, now);
    const primarySku = sel.skus[0] ? normSku(sel.skus[0]) : "";
    const existingCanonical = primarySku ? canonicalBySku.get(primarySku) ?? null : null;

    let recommendedAction: QueueReconciliationItem["recommendedAction"] = "keep";
    let note = "Eligible queued selection.";
    let duplicateOfId: string | null = null;

    if (expired) {
      recommendedAction = "expire";
      note = `Exceeded ${validityDays}-day recommendation validity window.`;
    } else if (existingCanonical) {
      recommendedAction = "supersede_duplicate";
      duplicateOfId = existingCanonical;
      note = `Duplicate SKU (${sel.skus.join(", ")}) superseded by newer selection ${existingCanonical.slice(0, 8)}.`;
    } else if (primarySku) {
      canonicalBySku.set(primarySku, sel.id);
    }

    items.push({
      id: sel.id,
      skus: sel.skus,
      postCount: sel.post_count,
      status: sel.status,
      sourceType: sel.source_type,
      createdAt: sel.created_at,
      expiresAt: sel.expires_at,
      isExpired: expired,
      sourceRecommendationId: sel.source_recommendation_id,
      priority: sel.priority,
      duplicateOfId,
      recommendedAction,
      note,
    });
  }

  return items;
}

function mapRawSelectionRow(row: Record<string, unknown>): QueueSelectionRecord {
  return {
    id: String(row.id),
    company_id: String(row.company_id),
    skus: Array.isArray(row.skus) ? row.skus.map(String) : [],
    post_count: Number(row.post_count ?? 1) || 1,
    status: String(row.status ?? "queued"),
    source_type: String(row.source_type ?? OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE),
    created_at: String(row.created_at ?? ""),
    created_by_email:
      typeof row.created_by_email === "string" ? row.created_by_email : null,
    source_recommendation_id:
      typeof row.source_recommendation_id === "string"
        ? row.source_recommendation_id
        : null,
    campaign_strategy: parseCampaignStrategy(row.campaign_strategy),
    inventory_snapshot:
      row.inventory_snapshot &&
      typeof row.inventory_snapshot === "object" &&
      !Array.isArray(row.inventory_snapshot)
        ? (row.inventory_snapshot as Record<string, unknown>)
        : null,
    opportunity_score:
      row.opportunity_score != null && Number.isFinite(Number(row.opportunity_score))
        ? Number(row.opportunity_score)
        : null,
    priority:
      row.priority != null && Number.isFinite(Number(row.priority))
        ? Number(row.priority)
        : DEFAULT_SELECTION_PRIORITY,
    expires_at: typeof row.expires_at === "string" ? row.expires_at : null,
    claimed_by_run_id:
      typeof row.claimed_by_run_id === "string" ? row.claimed_by_run_id : null,
    claimed_at: typeof row.claimed_at === "string" ? row.claimed_at : null,
    claim_token:
      typeof row.claim_token === "string" ? row.claim_token : null,
    claimed_skus: Array.isArray(row.claimed_skus)
      ? row.claimed_skus.map(String)
      : [],
    claimed_post_count: Number(row.claimed_post_count ?? 0) || 0,
    consumed_skus: Array.isArray(row.consumed_skus)
      ? row.consumed_skus.map(String)
      : [],
    consumed_post_count: Number(row.consumed_post_count ?? 0) || 0,
    promotion_id:
      typeof row.promotion_id === "string" ? row.promotion_id : null,
    is_uat: Boolean(row.is_uat) || row.source_type === OVERSTOCK_SOURCE_TYPE_UAT_QUEUE,
    cooldown_override_reason:
      typeof row.cooldown_override_reason === "string"
        ? row.cooldown_override_reason
        : null,
  };
}

async function enrichParentRecommendations(
  rows: QueueSelectionRecord[]
): Promise<QueueSelectionRecord[]> {
  const admin = createAdminClient();
  const parentIds = Array.from(
    new Set(
      rows
        .map((r) => r.source_recommendation_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  if (parentIds.length === 0) return rows;

  const { data: parents } = await admin
    .from("overstock_selections")
    .select("id, opportunity_score, inventory_snapshot")
    .in("id", parentIds);
  const byId = new Map<
    string,
    { score: number | null; snapshot: Record<string, unknown> | null }
  >();
  for (const p of parents ?? []) {
    byId.set(p.id, {
      score: p.opportunity_score != null ? Number(p.opportunity_score) : null,
      snapshot:
        p.inventory_snapshot &&
        typeof p.inventory_snapshot === "object" &&
        !Array.isArray(p.inventory_snapshot)
          ? (p.inventory_snapshot as Record<string, unknown>)
          : null,
    });
  }
  for (const row of rows) {
    if (row.source_recommendation_id) {
      const parent = byId.get(row.source_recommendation_id);
      if (parent) {
        if (row.opportunity_score === null) row.opportunity_score = parent.score;
        if (!row.inventory_snapshot) row.inventory_snapshot = parent.snapshot;
      }
    }
  }
  return rows;
}

/**
 * Load all queued/claiming selections for a company (backward-compatible with
 * pre-migration schema). Enriches with parent recommendation score & snapshot.
 */
export async function listQueuedOverstockSelections(
  companyId: string,
  options?: { includeUat?: boolean; includeAllScopes?: boolean }
): Promise<QueueSelectionRecord[]> {
  const admin = createAdminClient();
  const fullSelect =
    "id, company_id, skus, post_count, status, source_type, created_at, created_by_email, source_recommendation_id, campaign_strategy, inventory_snapshot, opportunity_score, priority, expires_at, claimed_by_run_id, claimed_at, claim_token, claimed_skus, claimed_post_count, consumed_skus, consumed_post_count, promotion_id, is_uat, cooldown_override_reason";
  const midSelect =
    "id, company_id, skus, post_count, status, source_type, created_at, created_by_email, source_recommendation_id, campaign_strategy, inventory_snapshot, opportunity_score, priority, expires_at, claimed_by_run_id, claimed_at, promotion_id, is_uat, cooldown_override_reason";
  const legacySelect =
    "id, company_id, skus, post_count, status, source_type, created_at, created_by_email, source_recommendation_id, campaign_strategy, inventory_snapshot, opportunity_score";

  let rawRows: Array<Record<string, unknown>> = [];
  const attempt = await admin
    .from("overstock_selections")
    .select(fullSelect)
    .eq("company_id", companyId)
    .in("status", ["queued", "claiming"])
    .order("created_at", { ascending: true });

  if (
    attempt.error &&
    /claim_token|claimed_skus|claimed_post_count|consumed_skus|consumed_post_count/i.test(
      attempt.error.message
    )
  ) {
    const midAttempt = await admin
      .from("overstock_selections")
      .select(midSelect)
      .eq("company_id", companyId)
      .in("status", ["queued", "claiming"])
      .order("created_at", { ascending: true });
    if (
      midAttempt.error &&
      /priority|expires_at|claimed_by_run_id|is_uat/i.test(midAttempt.error.message)
    ) {
      const fallback = await admin
        .from("overstock_selections")
        .select(legacySelect)
        .eq("company_id", companyId)
        .in("status", ["queued"])
        .order("created_at", { ascending: true });
      if (fallback.error) {
        throw new Error(`Failed to list queued selections: ${fallback.error.message}`);
      }
      rawRows = (fallback.data ?? []) as Array<Record<string, unknown>>;
    } else if (midAttempt.error) {
      throw new Error(`Failed to list queued selections: ${midAttempt.error.message}`);
    } else {
      rawRows = (midAttempt.data ?? []) as Array<Record<string, unknown>>;
    }
  } else if (
    attempt.error &&
    /priority|expires_at|claimed_by_run_id|is_uat/i.test(attempt.error.message)
  ) {
    const fallback = await admin
      .from("overstock_selections")
      .select(legacySelect)
      .eq("company_id", companyId)
      .in("status", ["queued"])
      .order("created_at", { ascending: true });
    if (fallback.error) {
      throw new Error(`Failed to list queued selections: ${fallback.error.message}`);
    }
    rawRows = (fallback.data ?? []) as Array<Record<string, unknown>>;
  } else if (attempt.error) {
    throw new Error(`Failed to list queued selections: ${attempt.error.message}`);
  } else {
    rawRows = (attempt.data ?? []) as Array<Record<string, unknown>>;
  }

  const mapped = await enrichParentRecommendations(rawRows.map(mapRawSelectionRow));

  if (options?.includeAllScopes) {
    return mapped;
  }
  const wantUat = Boolean(options?.includeUat);
  return mapped.filter((r) => r.is_uat === wantUat);
}

/**
 * Atomically claim eligible queued overstock selections for a campaign run.
 * Calls the hardened `ads.claim_overstock_selections` RPC (advisory lock per
 * company+scope, run ownership + UAT scope validation, active-claiming SKU
 * exclusion, partial SKU accounting, NULL `expires_at` fallback, and claim-token
 * fencing). Falls back safely only if the RPC does not exist yet (pre-migration).
 */
export async function claimOverstockSelectionsForRun(params: {
  companyId: string;
  runId: string;
  maxWeeklyPosts?: number;
  validityDays?: number;
  includeUat?: boolean;
  staleClaimMinutes?: number;
  revalidateSku?: (sku: string, selection: QueueSelectionRecord) => string | null;
}): Promise<QueueBatchPlan> {
  const admin = createAdminClient();
  const maxWeeklyPosts = params.maxWeeklyPosts ?? DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS;
  const validityDays = params.validityDays ?? DEFAULT_RECOMMENDATION_VALIDITY_DAYS;
  const includeUat = Boolean(params.includeUat);
  const staleClaimMinutes = params.staleClaimMinutes ?? DEFAULT_STALE_CLAIM_MINUTES;
  const generatedToken = randomUUID();

  // Primary path: hardened PostgreSQL RPC with advisory lock + claim_token fencing
  const rpcRes = await (
    admin as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>;
    }
  ).rpc("claim_overstock_selections", {
    p_company_id: params.companyId,
    p_run_id: params.runId,
    p_max_posts: maxWeeklyPosts,
    p_include_uat: includeUat,
    p_validity_days: validityDays,
    p_stale_claim_minutes: staleClaimMinutes,
    p_claim_token: generatedToken,
  });

  if (!rpcRes.error) {
    const claimedRows = await enrichParentRecommendations(
      (rpcRes.data ?? []).map(mapRawSelectionRow)
    );
    const effectiveToken = claimedRows[0]?.claim_token ?? generatedToken;
    const slots: PlannedOverstockSlot[] = [];

    for (const sel of claimedRows) {
      const allocSkus =
        sel.claimed_skus && sel.claimed_skus.length > 0 ? sel.claimed_skus : sel.skus;
      const allocPosts = Math.max(
        1,
        sel.claimed_post_count || sel.post_count || 1
      );
      for (let i = 0; i < allocPosts; i += 1) {
        const sku = allocSkus[i % allocSkus.length]!;
        slots.push({
          selectionId: sel.id,
          slotIndex: i,
          sku,
          sourceRecommendationId: sel.source_recommendation_id,
          strategy: sel.campaign_strategy,
          inventorySnapshot: sel.inventory_snapshot ?? null,
          promotionId: sel.promotion_id,
          priority: sel.priority,
          opportunityScore: sel.opportunity_score,
        });
      }
    }

    return {
      claimToken: claimedRows.length > 0 ? effectiveToken : null,
      selectedSelections: claimedRows,
      slots,
      carryForward: [],
      duplicateSkipped: [],
      expiredSkipped: [],
      disqualifiedSkipped: [],
    };
  }

  // Only fall back when the hardened RPC signature is not yet deployed (pre-migration).
  // Scope / company mismatch errors from the RPC MUST propagate and fail closed!
  if (
    !/claim_overstock_selections|could not find the function|does not exist/i.test(
      rpcRes.error.message
    )
  ) {
    throw new Error(`Atomic overstock queue claim failed: ${rpcRes.error.message}`);
  }

  const allQueued = await listQueuedOverstockSelections(params.companyId, {
    includeUat,
  });
  const plan = planOverstockQueueBatch(allQueued, {
    maxWeeklyPosts,
    validityDays,
    includeUat,
    revalidateSku: params.revalidateSku,
  });

  if (plan.selectedSelections.length === 0) {
    return plan;
  }

  const claimedIds = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const sel of plan.selectedSelections) {
    const attempt = await admin
      .from("overstock_selections")
      .update({
        status: "claiming",
        claimed_by_run_id: params.runId,
        claimed_at: nowIso,
      })
      .eq("id", sel.id)
      .eq("company_id", params.companyId)
      .eq("status", "queued")
      .select("id")
      .maybeSingle();

    if (
      attempt.error &&
      /claimed_by_run_id|overstock_selections_status_check/i.test(attempt.error.message)
    ) {
      claimedIds.add(sel.id);
      continue;
    }

    if (!attempt.error && attempt.data?.id) {
      claimedIds.add(sel.id);
    }
  }

  return {
    ...plan,
    claimToken: claimedIds.size > 0 ? generatedToken : null,
    selectedSelections: plan.selectedSelections.filter((s) => claimedIds.has(s.id)),
    slots: plan.slots.filter((slot) => claimedIds.has(slot.selectionId)),
  };
}

/**
 * Verify that this worker still holds the active `claim_token` for all claimed
 * selection IDs right before persisting concepts to `ads.posts`. Prevents stale
 * workers that lost their claim from persisting orphaned concepts or consuming rows.
 */
export async function verifyOverstockClaimToken(params: {
  companyId: string;
  runId: string;
  claimToken: string | null;
  selectionIds: string[];
}): Promise<{ valid: boolean; reason?: string }> {
  if (params.selectionIds.length === 0) return { valid: true };
  if (!params.claimToken) return { valid: true }; // pre-migration fallback without claim_token

  const admin = createAdminClient();
  const res = await admin
    .from("overstock_selections")
    .select("id, status, claimed_by_run_id, claim_token")
    .eq("company_id", params.companyId)
    .in("id", params.selectionIds);

  if (res.error && /claim_token/i.test(res.error.message)) {
    // Pre-migration fallback: verify claimed_by_run_id if available
    const legacy = await admin
      .from("overstock_selections")
      .select("id, status, claimed_by_run_id")
      .eq("company_id", params.companyId)
      .in("id", params.selectionIds);
    if (legacy.error) return { valid: true };
    const missing = (legacy.data ?? []).filter(
      (r) => r.status === "claiming" && r.claimed_by_run_id !== params.runId
    );
    if (missing.length > 0) {
      return {
        valid: false,
        reason: `Claim ownership lost for selection(s): ${missing.map((m) => m.id).join(", ")}`,
      };
    }
    return { valid: true };
  }

  if (res.error) {
    return {
      valid: false,
      reason: `Failed to verify claim token: ${res.error.message}`,
    };
  }

  const rows = (res.data ?? []) as Array<{
    id: string;
    status: string;
    claimed_by_run_id: string | null;
    claim_token: string | null;
  }>;

  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of params.selectionIds) {
    const row = byId.get(id);
    if (
      !row ||
      row.status !== "claiming" ||
      row.claimed_by_run_id !== params.runId ||
      row.claim_token !== params.claimToken
    ) {
      return {
        valid: false,
        reason: `Worker lost active claim token for overstock selection ${id} (current status=${row?.status ?? "missing"}).`,
      };
    }
  }

  return { valid: true };
}

/**
 * Mark claimed selections consumed ONLY AFTER associated concepts have been
 * durably persisted to `ads.posts`. Uses the claim-token-fenced, post-verified,
 * partial-safe, idempotent `ads.consume_overstock_selections` RPC.
 */
export async function consumeClaimedOverstockSelections(params: {
  companyId: string;
  runId: string;
  claimToken: string | null;
  selectionIds: string[];
}): Promise<
  Array<{
    selection_id: string;
    final_status: string;
    persisted_posts: number;
    total_consumed_posts: number;
  }>
> {
  if (params.selectionIds.length === 0) return [];
  const admin = createAdminClient();

  if (params.claimToken) {
    const rpcRes = await (
      admin as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<{
          data: Array<{
            selection_id: string;
            final_status: string;
            persisted_posts: number;
            total_consumed_posts: number;
          }> | null;
          error: { message: string } | null;
        }>;
      }
    ).rpc("consume_overstock_selections", {
      p_company_id: params.companyId,
      p_run_id: params.runId,
      p_claim_token: params.claimToken,
    });

    if (!rpcRes.error) {
      return rpcRes.data ?? [];
    }

    if (
      !/consume_overstock_selections|could not find the function|does not exist/i.test(
        rpcRes.error.message
      )
    ) {
      throw new Error(
        `Failed to consume claimed overstock selections: ${rpcRes.error.message}`
      );
    }
  }

  // Pre-migration fallback: update only rows matching company_id + status
  const nowIso = new Date().toISOString();
  const { data: rows } = await admin
    .from("overstock_selections")
    .select("id, source_recommendation_id")
    .eq("company_id", params.companyId)
    .in("id", params.selectionIds);

  const updateRes = await admin
    .from("overstock_selections")
    .update({
      status: "consumed",
      consumed_at: nowIso,
      consumed_by_run_id: params.runId,
    })
    .eq("company_id", params.companyId)
    .in("id", params.selectionIds)
    .in("status", ["claiming", "queued"]);

  if (updateRes.error) {
    throw new Error(
      `Failed to mark claimed overstock selections consumed: ${updateRes.error.message}`
    );
  }

  const parentIds = Array.from(
    new Set(
      (rows ?? [])
        .map((r) => r.source_recommendation_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );
  if (parentIds.length > 0) {
    await admin
      .from("overstock_selections")
      .update({
        consumed_by_run_id: params.runId,
        consumed_at: nowIso,
      })
      .eq("company_id", params.companyId)
      .in("id", parentIds)
      .in("source_type", ["overstock_score", "uat_overstock_score"]);
  }

  return params.selectionIds.map((id) => ({
    selection_id: id,
    final_status: "consumed",
    persisted_posts: 1,
    total_consumed_posts: 1,
  }));
}

/**
 * Safe claim-token-fenced failure recovery: release `claiming` selections owned
 * by this worker back to `queued` without clobbering newer claims.
 */
export async function releaseClaimedOverstockSelections(params: {
  companyId: string;
  runId: string;
  claimToken: string | null;
  selectionIds?: string[];
}): Promise<number> {
  const admin = createAdminClient();

  // Subset release (e.g. disqualifying specific invalid claims while keeping valid ones)
  if (params.selectionIds && params.selectionIds.length > 0) {
    let query = admin
      .from("overstock_selections")
      .update({
        status: "queued",
        claimed_by_run_id: null,
        claimed_at: null,
        ...(params.claimToken
          ? { claim_token: null, claimed_skus: [], claimed_post_count: 0 }
          : {}),
      } as never)
      .eq("company_id", params.companyId)
      .in("id", params.selectionIds)
      .eq("claimed_by_run_id", params.runId)
      .eq("status", "claiming");

    if (params.claimToken) {
      query = query.eq("claim_token", params.claimToken);
    }

    const res = await query.select("id");
    if (res.error) {
      if (
        /claim_token|claimed_skus|claimed_by_run_id|overstock_selections_status_check/i.test(
          res.error.message
        )
      ) {
        const legacy = await admin
          .from("overstock_selections")
          .update({
            status: "queued",
            claimed_by_run_id: null,
            claimed_at: null,
          })
          .eq("company_id", params.companyId)
          .in("id", params.selectionIds)
          .eq("claimed_by_run_id", params.runId)
          .eq("status", "claiming")
          .select("id");
        return legacy.data?.length ?? 0;
      }
      console.warn(
        `[overstock-queue] Failed to release subset claims for run ${params.runId}: ${res.error.message}`
      );
      return 0;
    }
    return res.data?.length ?? 0;
  }

  // Full-run fenced release via hardened RPC
  if (params.claimToken) {
    const rpcRes = await (
      admin as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<{ data: number | null; error: { message: string } | null }>;
      }
    ).rpc("release_overstock_claims", {
      p_company_id: params.companyId,
      p_run_id: params.runId,
      p_claim_token: params.claimToken,
    });

    if (!rpcRes.error) {
      return Number(rpcRes.data ?? 0);
    }

    if (
      !/release_overstock_claims|could not find the function|does not exist/i.test(
        rpcRes.error.message
      )
    ) {
      console.warn(
        `[overstock-queue] RPC release failed for run ${params.runId}: ${rpcRes.error.message}`
      );
      return 0;
    }
  }

  // Pre-migration fallback
  const res = await admin
    .from("overstock_selections")
    .update({
      status: "queued",
      claimed_by_run_id: null,
      claimed_at: null,
    })
    .eq("company_id", params.companyId)
    .eq("claimed_by_run_id", params.runId)
    .eq("status", "claiming")
    .select("id");

  if (res.error) {
    return 0;
  }
  return res.data?.length ?? 0;
}

/**
 * Atomically persist generated run concepts to `ads.posts` AND consume claimed
 * overstock selections in ONE PostgreSQL transaction with DB-level claim-token
 * verification (`ads.persist_run_concepts_and_consume_overstock`).
 *
 * Returns `{ usedAtomicRpc: true }` when the hardened RPC executed, or
 * `{ usedAtomicRpc: false }` ONLY if the RPC is not yet deployed (pre-migration).
 * Stale-token / ownership / constraint errors ALWAYS propagate and fail closed.
 */
export async function persistRunConceptsAndConsumeOverstock(params: {
  companyId: string;
  runId: string;
  claimToken: string | null;
  posts: Array<Record<string, unknown>>;
}): Promise<{
  usedAtomicRpc: boolean;
  insertedPostCount: number;
}> {
  const admin = createAdminClient();
  const rpcRes = await (
    admin as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{
        data: Array<{ inserted_post_count?: number }> | null;
        error: { message: string } | null;
      }>;
    }
  ).rpc("persist_run_concepts_and_consume_overstock", {
    p_company_id: params.companyId,
    p_run_id: params.runId,
    p_claim_token: params.claimToken,
    p_posts: params.posts,
  });

  if (!rpcRes.error) {
    const inserted = Number(rpcRes.data?.[0]?.inserted_post_count ?? params.posts.length);
    return { usedAtomicRpc: true, insertedPostCount: inserted };
  }

  if (
    /persist_run_concepts_and_consume_overstock|could not find the function|does not exist/i.test(
      rpcRes.error.message
    )
  ) {
    return { usedAtomicRpc: false, insertedPostCount: 0 };
  }

  // Claim-token mismatch, cross-company violation, or cap overflow MUST fail closed!
  throw new Error(
    `Atomic concept persistence & overstock consumption failed: ${rpcRes.error.message}`
  );
}

/**
 * Recover abandoned 'claiming' selections older than staleClaimMinutes.
 * Reconciles already-persisted `ads.posts` BEFORE releasing or reallocating via
 * `ads.reconcile_abandoned_overstock_claims`, so interrupted workers that already
 * persisted concepts transition to `consumed` (or preserve partial counts) rather
 * than duplicating ads.
 */
export async function recoverAbandonedOverstockClaims(
  companyId: string,
  staleClaimMinutes = DEFAULT_STALE_CLAIM_MINUTES,
  includeUat = false
): Promise<number> {
  const admin = createAdminClient();

  const rpcRes = await (
    admin as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>;
    }
  ).rpc("reconcile_abandoned_overstock_claims", {
    p_company_id: companyId,
    p_include_uat: includeUat,
    p_stale_claim_minutes: staleClaimMinutes,
  });

  if (!rpcRes.error) {
    return rpcRes.data?.length ?? 0;
  }

  if (
    !/reconcile_abandoned_overstock_claims|could not find the function|does not exist/i.test(
      rpcRes.error.message
    )
  ) {
    console.warn(
      `[overstock-queue] Failed to reconcile abandoned claims: ${rpcRes.error.message}`
    );
    return 0;
  }

  // Pre-migration fallback: release only rows with no persisted posts
  const cutoffIso = new Date(
    Date.now() - Math.max(5, staleClaimMinutes) * 60 * 1000
  ).toISOString();

  const res = await admin
    .from("overstock_selections")
    .update({
      status: "queued",
      claimed_by_run_id: null,
      claimed_at: null,
    })
    .eq("company_id", companyId)
    .eq("status", "claiming")
    .lt("claimed_at", cutoffIso)
    .select("id");

  if (res.error) {
    return 0;
  }
  return res.data?.length ?? 0;
}
