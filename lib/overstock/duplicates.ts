/**
 * SKU-level duplicate prevention & cooldown enforcement across:
 *  - Multiple analysis batches
 *  - Repeated recommendation approvals
 *  - Manual queueing
 *  - Existing unconsumed selections
 *  - Active campaign concepts
 *  - Recently published product campaigns (configurable 14-day default)
 *
 * Supports authorized operator overrides with a recorded business justification.
 * Pure check functions + DB loader helpers.
 */
import {
  DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
  DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS,
  OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE,
  OVERSTOCK_SOURCE_TYPE_UAT_QUEUE,
  isIsoExpired,
} from "@/lib/overstock/config";
import { createAdminClient } from "@/lib/supabase/admin";

export type DuplicateBlockKind =
  | "already_queued"
  | "active_campaign"
  | "recent_published_cooldown"
  | "recommendation_expired"
  | "recommendation_already_actioned";

export type SkuDuplicateFinding = {
  sku: string;
  blocked: boolean;
  /** Cooldown blocks may be overridden with recorded business justification. */
  overridable: boolean;
  kind: DuplicateBlockKind | null;
  reason: string | null;
  relatedIds: string[];
  cooldownEndsAt?: string | null;
};

export type ExistingSelectionLite = {
  id: string;
  skus: string[];
  status: string;
  source_type: string;
  created_at: string;
  expires_at?: string | null;
  consumed_at?: string | null;
  is_uat?: boolean;
};

export type ExistingPostLite = {
  id: string;
  overstock_sku?: string | null;
  featured_product_sku?: string | null;
  concept?: string | null;
  pipeline_stage: string;
  gate1_status: string;
  gate2_status: string;
  published_at: string | null;
  created_at: string;
  archived_at?: string | null;
};

function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase();
}

function extractPostSkus(post: ExistingPostLite): string[] {
  const found = new Set<string>();
  if (post.overstock_sku) found.add(normalizeSku(post.overstock_sku));
  if (post.featured_product_sku) found.add(normalizeSku(post.featured_product_sku));
  if (post.concept) {
    const match = post.concept.match(/FEATURE_PRODUCT:\s*SKU\s+([A-Za-z0-9._-]+)/i);
    if (match?.[1]) found.add(normalizeSku(match[1]));
  }
  return Array.from(found);
}

function isPostActiveInCampaign(post: ExistingPostLite): boolean {
  if (post.archived_at) return false;
  if (post.pipeline_stage === "published") return false;
  if (
    post.pipeline_stage === "rejected" ||
    post.gate1_status === "rejected" ||
    post.gate2_status === "rejected"
  ) {
    return false;
  }
  return true;
}

/**
 * Pure SKU-level duplicate & cooldown check.
 */
export function evaluateSkuDuplicateStatus(params: {
  sku: string;
  existingSelections: ExistingSelectionLite[];
  existingPosts: ExistingPostLite[];
  cooldownDays?: number;
  validityDays?: number;
  isUat?: boolean;
  overrideReason?: string | null;
  now?: Date;
}): SkuDuplicateFinding {
  const skuNorm = normalizeSku(params.sku);
  const now = params.now ?? new Date();
  const cooldownDays = params.cooldownDays ?? DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS;
  const validityDays = params.validityDays ?? DEFAULT_RECOMMENDATION_VALIDITY_DAYS;
  const isUat = Boolean(params.isUat);
  const hasOverride = Boolean(params.overrideReason && params.overrideReason.trim().length >= 5);

  const expectedQueueSource = isUat
    ? OVERSTOCK_SOURCE_TYPE_UAT_QUEUE
    : OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE;

  // 1. Existing unconsumed, unexpired queued/claiming selection for this SKU
  const matchingQueued = params.existingSelections.filter((sel) => {
    if (sel.source_type !== expectedQueueSource) return false;
    if (sel.status !== "queued" && sel.status !== "claiming") return false;
    if (isIsoExpired(sel.expires_at, sel.created_at, validityDays, now)) return false;
    return sel.skus.some((s) => normalizeSku(s) === skuNorm);
  });

  if (matchingQueued.length > 0) {
    return {
      sku: params.sku,
      blocked: true,
      overridable: false,
      kind: "already_queued",
      reason: `SKU ${params.sku} already has ${matchingQueued.length} active queued selection(s). Reconcile or cancel existing queue entries instead of duplicating.`,
      relatedIds: matchingQueued.map((s) => s.id),
    };
  }

  // 2. Active campaign concept/post already targeting this SKU
  const activePosts = params.existingPosts.filter(
    (post) => isPostActiveInCampaign(post) && extractPostSkus(post).includes(skuNorm)
  );
  if (activePosts.length > 0) {
    return {
      sku: params.sku,
      blocked: true,
      overridable: false,
      kind: "active_campaign",
      reason: `SKU ${params.sku} already has ${activePosts.length} active campaign post(s) in progress.`,
      relatedIds: activePosts.map((p) => p.id),
    };
  }

  // 3. Recently published product campaign within cooldown window (14d default)
  const cooldownMs = cooldownDays * 24 * 60 * 60 * 1000;
  const recentPublished = params.existingPosts.filter((post) => {
    if (post.pipeline_stage !== "published" || !post.published_at) return false;
    if (!extractPostSkus(post).includes(skuNorm)) return false;
    const pubMs = Date.parse(post.published_at);
    if (Number.isNaN(pubMs)) return false;
    return now.getTime() - pubMs < cooldownMs;
  });

  if (recentPublished.length > 0) {
    const latestPubMs = Math.max(
      ...recentPublished.map((p) => Date.parse(p.published_at!))
    );
    const cooldownEndsAt = new Date(latestPubMs + cooldownMs).toISOString();
    if (!hasOverride) {
      return {
        sku: params.sku,
        blocked: true,
        overridable: true,
        kind: "recent_published_cooldown",
        reason: `SKU ${params.sku} was published within the ${cooldownDays}-day repeat campaign cooldown (ends ${cooldownEndsAt.slice(0, 10)}). Provide an operator override justification to proceed.`,
        relatedIds: recentPublished.map((p) => p.id),
        cooldownEndsAt,
      };
    }
    return {
      sku: params.sku,
      blocked: false,
      overridable: true,
      kind: "recent_published_cooldown",
      reason: `Cooldown overridden by operator: ${params.overrideReason!.trim()}`,
      relatedIds: recentPublished.map((p) => p.id),
      cooldownEndsAt,
    };
  }

  return {
    sku: params.sku,
    blocked: false,
    overridable: false,
    kind: null,
    reason: null,
    relatedIds: [],
  };
}

/**
 * Load recent selections and posts for a company to run live duplicate checks.
 * Gracefully degrades if closeout additive columns are not migrated yet.
 */
export async function loadDuplicateCheckInputs(
  companyId: string,
  cooldownDays = DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS
): Promise<{
  selections: ExistingSelectionLite[];
  posts: ExistingPostLite[];
}> {
  const admin = createAdminClient();
  const sinceIso = new Date(
    Date.now() - Math.max(cooldownDays, 30) * 24 * 60 * 60 * 1000
  ).toISOString();

  // Selections query with graceful fallback for pre-migration DB
  let selData: ExistingSelectionLite[] = [];
  const selFull = await admin
    .from("overstock_selections")
    .select("id, skus, status, source_type, created_at, expires_at, consumed_at, is_uat")
    .eq("company_id", companyId)
    .in("status", ["queued", "claiming", "consumed", "approved"])
    .order("created_at", { ascending: false })
    .limit(200);

  if (selFull.error && /expires_at|is_uat/i.test(selFull.error.message)) {
    const selLegacy = await admin
      .from("overstock_selections")
      .select("id, skus, status, source_type, created_at, consumed_at")
      .eq("company_id", companyId)
      .in("status", ["queued", "claiming", "consumed", "approved"])
      .order("created_at", { ascending: false })
      .limit(200);
    selData = (selLegacy.data ?? []) as ExistingSelectionLite[];
  } else if (!selFull.error) {
    selData = (selFull.data ?? []) as ExistingSelectionLite[];
  }

  // Posts query with graceful fallback for pre-migration DB
  let postRows: ExistingPostLite[] = [];
  const postFull = await admin
    .from("posts")
    .select(
      "id, overstock_sku, featured_product_id, concept, pipeline_stage, gate1_status, gate2_status, published_at, created_at, archived_at"
    )
    .eq("company_id", companyId)
    .gte("created_at", sinceIso)
    .limit(300);

  let rawPosts: Array<Record<string, unknown>> = [];
  if (postFull.error && /overstock_sku|archived_at/i.test(postFull.error.message)) {
    const postLegacy = await admin
      .from("posts")
      .select(
        "id, featured_product_id, concept, pipeline_stage, gate1_status, gate2_status, published_at, created_at"
      )
      .eq("company_id", companyId)
      .gte("created_at", sinceIso)
      .limit(300);
    rawPosts = (postLegacy.data ?? []) as Array<Record<string, unknown>>;
  } else if (!postFull.error) {
    rawPosts = (postFull.data ?? []) as Array<Record<string, unknown>>;
  }

  // Resolve featured_product_id -> sku so product-based posts also enforce SKU cooldown
  const photoIds = Array.from(
    new Set(
      rawPosts
        .map((p) => p.featured_product_id)
        .filter((v): v is string => typeof v === "string" && v.length > 0)
    )
  );
  const skuByPhotoId = new Map<string, string>();
  if (photoIds.length > 0) {
    const { data: photos } = await admin
      .from("product_photos")
      .select("id, sku")
      .in("id", photoIds);
    for (const ph of photos ?? []) {
      if (ph.sku) skuByPhotoId.set(ph.id, ph.sku);
    }
  }

  postRows = rawPosts.map((p) => ({
    id: String(p.id),
    overstock_sku: typeof p.overstock_sku === "string" ? p.overstock_sku : null,
    featured_product_sku:
      typeof p.featured_product_id === "string"
        ? (skuByPhotoId.get(p.featured_product_id) ?? null)
        : null,
    concept: typeof p.concept === "string" ? p.concept : null,
    pipeline_stage: String(p.pipeline_stage ?? "ideation"),
    gate1_status: String(p.gate1_status ?? "pending"),
    gate2_status: String(p.gate2_status ?? "pending"),
    published_at: typeof p.published_at === "string" ? p.published_at : null,
    created_at: String(p.created_at ?? ""),
    archived_at: typeof p.archived_at === "string" ? p.archived_at : null,
  }));

  return { selections: selData, posts: postRows };
}
