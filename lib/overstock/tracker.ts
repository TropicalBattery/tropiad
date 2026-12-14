import type { MinimalPhotoRecord } from "@/lib/products/photo-readiness";

export type OverstockTrackerLifecycleStatus =
  | "queued"
  | "photo_required"
  | "added_to_campaign"
  | "awaiting_approval"
  | "in_production"
  | "ready_for_review"
  | "approved"
  | "scheduled"
  | "published"
  | "failed_or_rejected"
  | "expired_or_cancelled";

export type OverstockTrackerPhotoReadiness =
  | "ready"
  | "linkable"
  | "photo_required"
  | "awaiting_confirmation"
  | "inactive";

export type OverstockTrackerEntry = {
  id: string;
  selectionId: string | null;
  recommendationId: string | null;
  postId: string | null;
  runId: string | null;
  campaignWeek: string | null;
  sku: string;
  productName: string;
  sourceType: string;
  priority: number;
  opportunityScore: number | null;
  postCount: number;
  createdAt: string;
  createdByEmail: string | null;
  rawSelectionStatus: string;
  lifecycleStatus: OverstockTrackerLifecycleStatus;
  lifecycleLabel: string;
  photoReadiness: OverstockTrackerPhotoReadiness;
  photoReadinessLabel: string;
  contentStatusLabel: string;
  workspaceHref: string | null;
  photosHref: string;
  /** Reconciliation fields for still-queued entries */
  isRedundantDuplicate: boolean;
  duplicateOfId: string | null;
  isExpired: boolean;
  reconciliationNote: string | null;
  canAddToCurrentCampaign: boolean;
};

export const LIFECYCLE_LABELS: Record<OverstockTrackerLifecycleStatus, string> = {
  queued: "Queued",
  photo_required: "Photograph required",
  added_to_campaign: "Added to campaign",
  awaiting_approval: "Awaiting concept approval",
  in_production: "In production",
  ready_for_review: "Ready for review",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published",
  failed_or_rejected: "Failed or rejected",
  expired_or_cancelled: "Expired or cancelled",
};

export const PHOTO_READINESS_LABELS: Record<
  OverstockTrackerPhotoReadiness,
  string
> = {
  ready: "Photo ready",
  linkable: "Photo ready to link",
  photo_required: "Photo required",
  awaiting_confirmation: "Awaiting confirmation",
  inactive: "Photo inactive",
};

export type TrackerSelectionInput = {
  id: string;
  skus: string[];
  post_count: number;
  status: string;
  source_type: string;
  priority: number | null;
  opportunity_score: number | null;
  source_recommendation_id: string | null;
  claimed_by_run_id: string | null;
  consumed_by_run_id: string | null;
  inventory_snapshot?: Record<string, unknown> | null;
  created_at: string;
  created_by_email: string | null;
};

export type TrackerPostInput = {
  id: string;
  run_id: string | null;
  overstock_sku: string | null;
  overstock_selection_id: string | null;
  overstock_recommendation_id: string | null;
  overstock_inventory_snapshot?: Record<string, unknown> | null;
  featured_product_id: string | null;
  gate1_status: string;
  gate2_status: string;
  pipeline_stage: string;
  scheduled_at: string | null;
  published_at: string | null;
  archived_at: string | null;
  created_at: string;
};

function resolveSkuPhotoReadiness(params: {
  sku: string;
  linkedPhotoId: string | null;
  photos: MinimalPhotoRecord[];
}): OverstockTrackerPhotoReadiness {
  const skuKey = params.sku.trim().toUpperCase();

  if (params.linkedPhotoId) {
    const linked = params.photos.find((p) => p.id === params.linkedPhotoId);
    if (linked) {
      if (linked.match_status === "confirmed" && linked.active) return "ready";
      if (linked.match_status === "confirmed" && !linked.active) return "inactive";
      return "awaiting_confirmation";
    }
  }

  let hasConfirmedActive = false;
  let hasConfirmedInactive = false;
  let hasUnconfirmed = false;

  for (const p of params.photos) {
    const pSku = p.sku?.trim().toUpperCase() ?? "";
    const sSku = p.suggested_sku?.trim().toUpperCase() ?? "";
    if (pSku !== skuKey && sSku !== skuKey) continue;
    if (p.match_status === "confirmed" && p.active && pSku === skuKey) {
      hasConfirmedActive = true;
    } else if (p.match_status === "confirmed" && !p.active && pSku === skuKey) {
      hasConfirmedInactive = true;
    } else {
      hasUnconfirmed = true;
    }
  }

  if (hasConfirmedActive) {
    return params.linkedPhotoId ? "ready" : "linkable";
  }
  if (hasConfirmedInactive) return "inactive";
  if (hasUnconfirmed) return "awaiting_confirmation";
  return "photo_required";
}

function derivePostLifecycle(
  post: TrackerPostInput,
  photoReadiness: OverstockTrackerPhotoReadiness
): {
  status: OverstockTrackerLifecycleStatus;
  contentStatusLabel: string;
} {
  if (post.published_at) {
    return { status: "published", contentStatusLabel: "Published" };
  }
  if (
    post.pipeline_stage === "failed" ||
    post.pipeline_stage === "rejected" ||
    post.gate1_status === "rejected" ||
    post.gate2_status === "rejected"
  ) {
    return {
      status: "failed_or_rejected",
      contentStatusLabel:
        post.pipeline_stage === "failed" ? "Production failed" : "Rejected",
    };
  }
  if (post.scheduled_at && post.gate2_status === "approved") {
    return { status: "scheduled", contentStatusLabel: "Scheduled" };
  }
  if (post.gate2_status === "approved") {
    return { status: "approved", contentStatusLabel: "Approved (unscheduled)" };
  }
  if (post.pipeline_stage === "ready" && post.gate2_status === "pending") {
    return { status: "ready_for_review", contentStatusLabel: "Ready for review" };
  }
  if (
    post.gate1_status === "approved" &&
    (post.pipeline_stage === "producing" ||
      post.pipeline_stage === "visual" ||
      post.pipeline_stage === "ideation")
  ) {
    return { status: "in_production", contentStatusLabel: "In production" };
  }
  if (post.gate1_status === "pending") {
    if (
      photoReadiness === "photo_required" ||
      photoReadiness === "awaiting_confirmation" ||
      photoReadiness === "inactive"
    ) {
      return {
        status: "photo_required",
        contentStatusLabel: "Awaiting concept approval (photo needed)",
      };
    }
    return {
      status: "awaiting_approval",
      contentStatusLabel: "Awaiting concept approval",
    };
  }
  return { status: "added_to_campaign", contentStatusLabel: "Added to campaign" };
}

export function buildOverstockCampaignTracker(params: {
  companySlug: string;
  selections: TrackerSelectionInput[];
  posts: TrackerPostInput[];
  runWeekById: Record<string, string>;
  productNameBySku: Record<string, string>;
  photos: MinimalPhotoRecord[];
  reconciliationById: Record<
    string,
    {
      recommendedAction: "keep" | "supersede_duplicate" | "expire";
      duplicateOfId: string | null;
      isExpired: boolean;
      note: string;
    }
  >;
  canAddToCurrentCampaign: boolean;
  currentRunOverstockSkus: Set<string>;
}): OverstockTrackerEntry[] {
  const {
    companySlug,
    selections,
    posts,
    runWeekById,
    productNameBySku,
    photos,
    reconciliationById,
    canAddToCurrentCampaign,
    currentRunOverstockSkus,
  } = params;

  const photosHref = `/dashboard/${companySlug}/overstock?tab=photos`;
  const postBySelectionId = new Map<string, TrackerPostInput>();
  const postByRecIdAndSku = new Map<string, TrackerPostInput>();
  const matchedPostIds = new Set<string>();

  for (const post of posts) {
    if (post.overstock_selection_id && !postBySelectionId.has(post.overstock_selection_id)) {
      postBySelectionId.set(post.overstock_selection_id, post);
    }
    if (post.overstock_recommendation_id && post.overstock_sku) {
      const key = `${post.overstock_recommendation_id}:${post.overstock_sku.trim().toUpperCase()}`;
      if (!postByRecIdAndSku.has(key)) {
        postByRecIdAndSku.set(key, post);
      }
    }
  }

  const entries: OverstockTrackerEntry[] = [];

  for (const sel of selections) {
    const sku = (sel.skus[0] ?? "").trim();
    if (!sku) continue;
    const skuKey = sku.toUpperCase();

    const matchedPost =
      postBySelectionId.get(sel.id) ??
      (sel.source_recommendation_id
        ? postByRecIdAndSku.get(`${sel.source_recommendation_id}:${skuKey}`)
        : undefined) ??
      null;

    if (matchedPost) {
      matchedPostIds.add(matchedPost.id);
    }

    const snapName =
      typeof sel.inventory_snapshot?.product_name === "string"
        ? sel.inventory_snapshot.product_name
        : typeof matchedPost?.overstock_inventory_snapshot?.product_name === "string"
          ? matchedPost.overstock_inventory_snapshot.product_name
          : null;
    const productName = productNameBySku[skuKey] || snapName || sku;

    const photoReadiness = resolveSkuPhotoReadiness({
      sku,
      linkedPhotoId: matchedPost?.featured_product_id ?? null,
      photos,
    });

    const runId =
      matchedPost?.run_id ??
      sel.consumed_by_run_id ??
      sel.claimed_by_run_id ??
      null;
    const campaignWeek = runId ? (runWeekById[runId] ?? null) : null;

    const recon = reconciliationById[sel.id];
    const isRedundantDuplicate = recon?.recommendedAction === "supersede_duplicate";
    const isExpired = Boolean(recon?.isExpired);

    let lifecycleStatus: OverstockTrackerLifecycleStatus;
    let contentStatusLabel: string;

    if (
      sel.status === "cancelled" ||
      sel.status === "expired" ||
      sel.status === "disqualified" ||
      sel.status === "superseded"
    ) {
      lifecycleStatus = "expired_or_cancelled";
      contentStatusLabel =
        sel.status.charAt(0).toUpperCase() + sel.status.slice(1);
    } else if (matchedPost) {
      const derived = derivePostLifecycle(matchedPost, photoReadiness);
      lifecycleStatus = derived.status;
      contentStatusLabel = derived.contentStatusLabel;
    } else if (sel.status === "consumed" || sel.status === "claimed") {
      lifecycleStatus = "added_to_campaign";
      contentStatusLabel =
        sel.status === "claimed" ? "Generating concept" : "Added to campaign";
    } else {
      // Queued
      lifecycleStatus =
        photoReadiness === "photo_required" ||
        photoReadiness === "awaiting_confirmation" ||
        photoReadiness === "inactive"
          ? "photo_required"
          : "queued";
      contentStatusLabel = "Queued for next campaign";
    }

    const needsArchiveScope =
      Boolean(matchedPost?.published_at) ||
      Boolean(matchedPost?.archived_at) ||
      matchedPost?.gate1_status === "rejected" ||
      matchedPost?.gate2_status === "rejected" ||
      matchedPost?.pipeline_stage === "rejected";

    const workspaceHref = matchedPost
      ? `/dashboard/${companySlug}/approve?${new URLSearchParams({
          ...(campaignWeek
            ? { week: campaignWeek }
            : matchedPost.run_id
              ? {}
              : { week: "all" }),
          postId: matchedPost.id,
          ...(needsArchiveScope ? { includeArchived: "true" } : {}),
        }).toString()}`
      : campaignWeek
        ? `/dashboard/${companySlug}/approve?week=${encodeURIComponent(campaignWeek)}`
        : null;

    const entryCanAdd =
      sel.status === "queued" &&
      !isRedundantDuplicate &&
      !isExpired &&
      canAddToCurrentCampaign &&
      !currentRunOverstockSkus.has(skuKey);

    entries.push({
      id: sel.id,
      selectionId: sel.id,
      recommendationId: sel.source_recommendation_id,
      postId: matchedPost?.id ?? null,
      runId,
      campaignWeek,
      sku,
      productName,
      sourceType: sel.source_type,
      priority: sel.priority ?? 100,
      opportunityScore: sel.opportunity_score,
      postCount: sel.post_count,
      createdAt: sel.created_at,
      createdByEmail: sel.created_by_email,
      rawSelectionStatus: sel.status,
      lifecycleStatus,
      lifecycleLabel: LIFECYCLE_LABELS[lifecycleStatus],
      photoReadiness,
      photoReadinessLabel: PHOTO_READINESS_LABELS[photoReadiness],
      contentStatusLabel,
      workspaceHref,
      photosHref,
      isRedundantDuplicate,
      duplicateOfId: recon?.duplicateOfId ?? null,
      isExpired,
      reconciliationNote: recon?.note ?? null,
      canAddToCurrentCampaign: entryCanAdd,
    });
  }

  // Include any overstock posts whose selection row wasn't in the recent selections slice
  for (const post of posts) {
    if (matchedPostIds.has(post.id) || post.archived_at) continue;
    const sku = (post.overstock_sku ?? "").trim();
    if (!sku) continue;
    const skuKey = sku.toUpperCase();
    const snapName =
      typeof post.overstock_inventory_snapshot?.product_name === "string"
        ? post.overstock_inventory_snapshot.product_name
        : null;
    const productName = productNameBySku[skuKey] || snapName || sku;
    const photoReadiness = resolveSkuPhotoReadiness({
      sku,
      linkedPhotoId: post.featured_product_id,
      photos,
    });
    const derived = derivePostLifecycle(post, photoReadiness);
    const campaignWeek = post.run_id ? (runWeekById[post.run_id] ?? null) : null;
    const needsArchiveScope =
      Boolean(post.published_at) ||
      Boolean(post.archived_at) ||
      post.gate1_status === "rejected" ||
      post.gate2_status === "rejected" ||
      post.pipeline_stage === "rejected";
    const workspaceHref = `/dashboard/${companySlug}/approve?${new URLSearchParams({
      ...(campaignWeek ? { week: campaignWeek } : { week: "all" }),
      postId: post.id,
      ...(needsArchiveScope ? { includeArchived: "true" } : {}),
    }).toString()}`;

    entries.push({
      id: `post:${post.id}`,
      selectionId: post.overstock_selection_id,
      recommendationId: post.overstock_recommendation_id,
      postId: post.id,
      runId: post.run_id,
      campaignWeek,
      sku,
      productName,
      sourceType: "campaign_post",
      priority: 100,
      opportunityScore: null,
      postCount: 1,
      createdAt: post.created_at,
      createdByEmail: null,
      rawSelectionStatus: "consumed",
      lifecycleStatus: derived.status,
      lifecycleLabel: LIFECYCLE_LABELS[derived.status],
      photoReadiness,
      photoReadinessLabel: PHOTO_READINESS_LABELS[photoReadiness],
      contentStatusLabel: derived.contentStatusLabel,
      workspaceHref,
      photosHref,
      isRedundantDuplicate: false,
      duplicateOfId: null,
      isExpired: false,
      reconciliationNote: null,
      canAddToCurrentCampaign: false,
    });
  }

  // Sort: active campaign & queued items first, then published/completed, then expired/cancelled
  const rankOrder: Record<OverstockTrackerLifecycleStatus, number> = {
    photo_required: 1,
    queued: 2,
    added_to_campaign: 3,
    awaiting_approval: 4,
    in_production: 5,
    ready_for_review: 6,
    approved: 7,
    scheduled: 8,
    published: 9,
    failed_or_rejected: 10,
    expired_or_cancelled: 11,
  };

  return entries.sort((a, b) => {
    const r = rankOrder[a.lifecycleStatus] - rankOrder[b.lifecycleStatus];
    if (r !== 0) return r;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

const HISTORICAL_SELECTION_STATUSES = new Set([
  "cancelled",
  "expired",
  "superseded",
  "disqualified",
]);

function trackerSkuKey(entry: OverstockTrackerEntry): string {
  return entry.sku.trim().toUpperCase();
}

function currentStatusRank(entry: OverstockTrackerEntry): number {
  if (entry.postId && entry.lifecycleStatus !== "failed_or_rejected") return 0;
  if (entry.rawSelectionStatus === "claimed") return 1;
  if (entry.rawSelectionStatus === "queued") return 2;
  if (entry.postId) return 3;
  if (
    entry.rawSelectionStatus === "consumed" ||
    entry.lifecycleStatus === "added_to_campaign"
  ) {
    return 4;
  }
  return 5;
}

function isHistoricalTrackerEntry(entry: OverstockTrackerEntry): boolean {
  return (
    HISTORICAL_SELECTION_STATUSES.has(entry.rawSelectionStatus) ||
    entry.lifecycleStatus === "expired_or_cancelled" ||
    entry.isRedundantDuplicate
  );
}

/**
 * Default tracker view: one current status per SKU.
 * Superseded, cancelled, duplicate, and older rows stay in history.
 */
export function partitionOverstockTrackerEntries(
  entries: OverstockTrackerEntry[]
): {
  current: OverstockTrackerEntry[];
  history: OverstockTrackerEntry[];
} {
  const history: OverstockTrackerEntry[] = [];
  const candidates: OverstockTrackerEntry[] = [];

  for (const entry of entries) {
    if (isHistoricalTrackerEntry(entry)) history.push(entry);
    else candidates.push(entry);
  }

  const chosenBySku = new Map<string, OverstockTrackerEntry>();
  for (const entry of candidates) {
    const key = trackerSkuKey(entry);
    const existing = chosenBySku.get(key);
    if (!existing) {
      chosenBySku.set(key, entry);
      continue;
    }
    const rankDelta = currentStatusRank(entry) - currentStatusRank(existing);
    const newer =
      rankDelta < 0 ||
      (rankDelta === 0 && entry.createdAt.localeCompare(existing.createdAt) > 0);
    if (newer) {
      history.push(existing);
      chosenBySku.set(key, entry);
    } else {
      history.push(entry);
    }
  }

  const current = Array.from(chosenBySku.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
  history.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { current, history };
}
