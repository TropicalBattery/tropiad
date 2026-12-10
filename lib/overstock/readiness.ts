/**
 * Marketing Readiness evaluation — strictly separated from deterministic
 * overstock opportunity scoring (lib/overstock/score.ts).
 *
 * Pure module: no DB, network, or AI calls.
 *
 * Key invariant:
 *   An SKU may score 92/100 as an inventory opportunity (including stock in
 *   transit/bond/port/clearing) while NOT being ready for immediate advertising
 *   (e.g. local available stock = 0, no confirmed photo, stale ERP sync, or
 *   already in an active campaign).
 */
import {
  DEFAULT_INVENTORY_MAX_STALE_HOURS,
  DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
  isIsoExpired,
} from "@/lib/overstock/config";

export type MarketingReadinessState =
  | "ready_for_marketing"
  | "product_photograph_required"
  | "inventory_unavailable"
  | "inventory_data_stale"
  | "already_queued"
  | "active_campaign_exists"
  | "recommendation_expired"
  | "requires_operator_review";

export type MarketingReadinessResult = {
  state: MarketingReadinessState;
  label: string;
  summary: string;
  canQueueImmediately: boolean;
  /** True when educational/lifestyle copy without product photo could be allowed after operator review. */
  canUseNonProductCreative: boolean;
  /** True when stock exists only in pipeline (in_transit/in_bond/at_port/in_clearing) and not on shelf. */
  incomingStockOnly: boolean;
  reasons: string[];
  tone: "success" | "warning" | "danger" | "neutral" | "info";
};

export type MarketingReadinessInput = {
  sku: string;
  productName: string | null;
  /** Stock immediately available locally for purchase. */
  quantityAvailable: number;
  /** Total inventory position including transit/bond/port/clearing. */
  stockPosition?: number | null;
  /** Months of cover (total position / monthly demand). */
  monthsOfCover: number | null;
  /** Whether item still satisfies overstock eligibility (MoC > 6, not discontinued, recent sales). */
  overstockEligible: boolean;
  /** Timestamp of last successful ERP inventory sync. */
  lastSyncAt: string | null;
  /** Max allowed age of inventory sync in hours (default 36). */
  maxStaleHours?: number;
  /** Whether a confirmed (and active, or UAT-allowlisted) product photograph exists. */
  hasConfirmedPhoto: boolean;
  /** Whether suggested/ambiguous photos exist awaiting operator confirmation. */
  hasUnconfirmedPhotoCandidate?: boolean;
  /** Whether an unconsumed queued selection already covers this SKU. */
  isAlreadyQueued?: boolean;
  /** Whether an active campaign concept/post already targets this SKU. */
  hasActiveCampaign?: boolean;
  /** Whether SKU is within the repeat-campaign cooldown window. */
  inCooldown?: boolean;
  /** Cooldown detail message if inCooldown is true. */
  cooldownReason?: string | null;
  /** Recommendation creation / expiry timestamps. */
  recommendationExpiresAt?: string | null;
  recommendationCreatedAt?: string | null;
  recommendationValidityDays?: number;
  /** Optional approved preorder promotion explicitly permitting incoming-stock advertising. */
  hasApprovedPreorderPromotion?: boolean;
  /** Whether an unapproved/conflicting promotion requires review. */
  hasPromotionConflict?: boolean;
  /** AI review soft flag (false triggers operator review, never changes score). */
  aiAdvertisable?: boolean | null;
  now?: Date;
};

export const READINESS_LABELS: Record<
  MarketingReadinessState,
  { label: string; tone: MarketingReadinessResult["tone"] }
> = {
  ready_for_marketing: { label: "Ready for marketing", tone: "success" },
  product_photograph_required: {
    label: "Product photograph required",
    tone: "warning",
  },
  inventory_unavailable: { label: "Inventory unavailable", tone: "danger" },
  inventory_data_stale: { label: "Inventory data stale", tone: "danger" },
  already_queued: { label: "Already queued", tone: "info" },
  active_campaign_exists: { label: "Active campaign exists", tone: "info" },
  recommendation_expired: { label: "Recommendation expired", tone: "neutral" },
  requires_operator_review: {
    label: "Requires operator review",
    tone: "warning",
  },
};

export function isInventorySyncStale(
  lastSyncAt: string | null | undefined,
  maxStaleHours = DEFAULT_INVENTORY_MAX_STALE_HOURS,
  now = new Date()
): { stale: boolean; ageHours: number | null; reason: string | null } {
  if (!lastSyncAt) {
    return {
      stale: true,
      ageHours: null,
      reason: "Inventory synchronization timestamp is unavailable.",
    };
  }
  const syncMs = Date.parse(lastSyncAt);
  if (Number.isNaN(syncMs)) {
    return {
      stale: true,
      ageHours: null,
      reason: "Inventory synchronization timestamp is invalid.",
    };
  }
  const ageHours = Math.max(0, (now.getTime() - syncMs) / (1000 * 60 * 60));
  if (ageHours > maxStaleHours) {
    return {
      stale: true,
      ageHours: Number(ageHours.toFixed(1)),
      reason: `Inventory data is ${ageHours.toFixed(1)}h old (exceeds ${maxStaleHours}h freshness limit).`,
    };
  }
  return { stale: false, ageHours: Number(ageHours.toFixed(1)), reason: null };
}

/**
 * Evaluate marketing readiness deterministically without altering opportunity score.
 */
export function evaluateMarketingReadiness(
  input: MarketingReadinessInput
): MarketingReadinessResult {
  const now = input.now ?? new Date();
  const maxStaleHours = input.maxStaleHours ?? DEFAULT_INVENTORY_MAX_STALE_HOURS;
  const validityDays =
    input.recommendationValidityDays ?? DEFAULT_RECOMMENDATION_VALIDITY_DAYS;

  const totalPosition = input.stockPosition ?? input.quantityAvailable;
  const incomingStockOnly =
    input.quantityAvailable <= 0 && totalPosition > 0;
  const reasons: string[] = [];

  const make = (
    state: MarketingReadinessState,
    summary: string,
    opts: { canQueueImmediately: boolean; canUseNonProductCreative?: boolean }
  ): MarketingReadinessResult => ({
    state,
    label: READINESS_LABELS[state].label,
    tone: READINESS_LABELS[state].tone,
    summary,
    canQueueImmediately: opts.canQueueImmediately,
    canUseNonProductCreative: opts.canUseNonProductCreative ?? false,
    incomingStockOnly,
    reasons,
  });

  // 1. Inventory freshness (fail-closed)
  const freshness = isInventorySyncStale(input.lastSyncAt, maxStaleHours, now);
  if (freshness.stale) {
    reasons.push(freshness.reason ?? "Inventory data is stale.");
    return make(
      "inventory_data_stale",
      freshness.reason ?? "ERP inventory synchronization is stale.",
      { canQueueImmediately: false }
    );
  }

  // 2. Recommendation expiry
  if (
    (input.recommendationExpiresAt || input.recommendationCreatedAt) &&
    isIsoExpired(
      input.recommendationExpiresAt,
      input.recommendationCreatedAt,
      validityDays,
      now
    )
  ) {
    reasons.push(
      `Recommendation exceeded its ${validityDays}-day validity window.`
    );
    return make(
      "recommendation_expired",
      `Expired after ${validityDays} days — re-run inventory analysis before marketing.`,
      { canQueueImmediately: false }
    );
  }

  // 3. Available local stock vs incoming pipeline stock
  if (input.quantityAvailable <= 0) {
    if (incomingStockOnly && input.hasApprovedPreorderPromotion) {
      reasons.push(
        "Local stock is 0; covered by an explicitly approved preorder promotion for incoming inventory."
      );
    } else if (incomingStockOnly) {
      reasons.push(
        `0 units available locally (${Math.round(totalPosition)} units in transit/bond/port/clearing cannot be advertised as immediately available without an approved preorder campaign).`
      );
      return make(
        "inventory_unavailable",
        `0 local units available (${Math.round(totalPosition)} incoming only; preorder not approved).`,
        { canQueueImmediately: false }
      );
    } else {
      reasons.push("No local stock is currently available for purchase.");
      return make(
        "inventory_unavailable",
        "Item is out of stock locally.",
        { canQueueImmediately: false }
      );
    }
  }

  // 4. Active campaign or existing queue
  if (input.hasActiveCampaign) {
    reasons.push("An active campaign concept or post already features this SKU.");
    return make(
      "active_campaign_exists",
      "An active campaign already exists for this SKU.",
      { canQueueImmediately: false }
    );
  }

  if (input.isAlreadyQueued) {
    reasons.push("This SKU is already queued for an upcoming campaign.");
    return make(
      "already_queued",
      "Already queued for the next campaign.",
      { canQueueImmediately: false }
    );
  }

  // 5. Verified product description
  const cleanName = (input.productName ?? "").trim();
  if (!cleanName || cleanName.length < 3) {
    reasons.push("Verified product description is missing.");
    return make(
      "requires_operator_review",
      "Missing verified product description in inventory catalogue.",
      { canQueueImmediately: false }
    );
  }

  // 6. Overstock qualification / cooldown / promotion conflict / AI soft flag
  if (!input.overstockEligible) {
    reasons.push(
      "SKU no longer meets overstock eligibility (MoC <= 6, discontinued, or inactive sales)."
    );
    return make(
      "requires_operator_review",
      "No longer qualifies as overstock — operator review required for general marketing.",
      { canQueueImmediately: false }
    );
  }

  if (input.inCooldown) {
    reasons.push(
      input.cooldownReason ??
        "SKU was recently marketed and is inside the repeat-campaign cooldown."
    );
    return make(
      "requires_operator_review",
      input.cooldownReason ??
        "Inside repeat product campaign cooldown — operator override with justification required.",
      { canQueueImmediately: false }
    );
  }

  if (input.hasPromotionConflict) {
    reasons.push(
      "Conflicting or unapproved promotion requires operator review before queueing."
    );
    return make(
      "requires_operator_review",
      "Conflicting or unapproved promotion attached to this SKU.",
      { canQueueImmediately: false }
    );
  }

  if (input.aiAdvertisable === false) {
    reasons.push(
      "AI interpretive review flagged creative/audience fit concerns (soft flag)."
    );
    return make(
      "requires_operator_review",
      "Flagged by AI review for operator fit verification before queueing.",
      { canQueueImmediately: false }
    );
  }

  // 7. Confirmed product photograph availability
  if (!input.hasConfirmedPhoto) {
    reasons.push(
      input.hasUnconfirmedPhotoCandidate
        ? "Suggested or ambiguous product photograph exists but has not been confirmed by an operator."
        : "No confirmed product photograph is linked to this SKU."
    );
    return make(
      "product_photograph_required",
      input.hasUnconfirmedPhotoCandidate
        ? "Confirm existing suggested product photograph before protected-product ads (or use educational/lifestyle direction)."
        : "No confirmed product photograph linked — upload/confirm a photo or choose non-product educational/lifestyle copy.",
      { canQueueImmediately: false, canUseNonProductCreative: true }
    );
  }

  reasons.push("Local stock available, sync fresh, and confirmed product photograph ready.");
  return make(
    "ready_for_marketing",
    "Ready for immediate product marketing.",
    { canQueueImmediately: true, canUseNonProductCreative: true }
  );
}
