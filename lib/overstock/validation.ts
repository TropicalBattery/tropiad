/**
 * Inventory & Pricing Validation across all 7 marketing workflow checkpoints:
 *   1. overstock_queueing
 *   2. campaign_ideation
 *   3. gate1_approval
 *   4. creative_production
 *   5. gate2_approval
 *   6. publication_authorization
 *   7. pre_publish (manual AND scheduled execution)
 *
 * Guarantees:
 *  - Fails closed for inventory-dependent publication if ERP data is missing or stale.
 *  - Distinguishes `inventory_unavailable` (hard hold) from `no_longer_overstock`
 *    (warning requiring operator review; product may still be marketed generally).
 *  - Validates authoritative selling prices (selling_price / retail_price / approved
 *    promotion price) — NEVER uses landed cost (`current_cost_local`) as advertised price.
 *  - Places invalid/expired offers on hold, records reason, notifies operator, and blocks publish.
 */
import {
  DEFAULT_INVENTORY_MAX_STALE_HOURS,
} from "@/lib/overstock/config";
import { isInventorySyncStale } from "@/lib/overstock/readiness";
import {
  isPreorderPromotion,
  isPromotionApproved,
  isPromotionDateValid,
} from "@/lib/promotions/coordination";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Post, Promotion } from "@/lib/supabase/types";

export type ValidationCheckpoint =
  | "overstock_queueing"
  | "campaign_ideation"
  | "gate1_approval"
  | "creative_production"
  | "gate2_approval"
  | "publication_authorization"
  | "pre_publish";

export type OfferValidationStatus = "valid" | "warning" | "held";

export type ValidationIssueCode =
  | "inventory_unavailable"
  | "incoming_stock_only_no_preorder"
  | "inventory_data_stale"
  | "inventory_lookup_failed"
  | "product_discontinued"
  | "no_longer_overstock"
  | "promotion_expired"
  | "promotion_not_approved"
  | "advertised_price_invalid"
  | "advertised_price_matches_landed_cost"
  | "missing_offer_conditions";

export type ValidationIssue = {
  code: ValidationIssueCode;
  severity: "warning" | "hold";
  message: string;
  recoveryAction: string;
};

export type InventoryValidationSnapshot = {
  sku: string;
  productName: string | null;
  isActive: boolean;
  isDiscontinued: boolean;
  quantityAvailable: number;
  stockPosition: number;
  monthsOfCover: number | null;
  overstockEligible: boolean;
  /** Authoritative selling/retail price from ERP (NOT landed cost). */
  sellingPrice: number | null;
  /** Internal landed cost — strictly for guarding against accidental disclosure. */
  landedCostLocal: number | null;
  lastSyncAt: string | null;
};

export type OfferValidationResult = {
  checkpoint: ValidationCheckpoint;
  status: OfferValidationStatus;
  /** True when workflow progression (e.g. publish/authorize) MUST be blocked. */
  blocked: boolean;
  sku: string | null;
  issues: ValidationIssue[];
  summary: string;
  validatedAt: string;
};

const STRICT_PUBLISH_CHECKPOINTS = new Set<ValidationCheckpoint>([
  "publication_authorization",
  "pre_publish",
]);

/**
 * Pure checkpoint validator — fully deterministic and offline testable.
 */
export function evaluateInventoryAndOfferValidation(params: {
  checkpoint: ValidationCheckpoint;
  sku: string | null;
  isOverstockPost: boolean;
  inventory: InventoryValidationSnapshot | null;
  inventoryLookupError?: string | null;
  promotion?: Promotion | null;
  promotionIdExpected?: string | null;
  promotionLookupError?: string | null;
  advertisedPrice?: number | null;
  maxStaleHours?: number;
  referenceDateIso?: string;
  now?: Date;
}): OfferValidationResult {
  const now = params.now ?? new Date();
  const validatedAt = now.toISOString();
  const referenceDateIso = params.referenceDateIso ?? validatedAt.slice(0, 10);
  const maxStaleHours = params.maxStaleHours ?? DEFAULT_INVENTORY_MAX_STALE_HOURS;
  const issues: ValidationIssue[] = [];

  const isInventoryDependent = Boolean(params.sku || params.isOverstockPost);
  const strictCheckpoint = STRICT_PUBLISH_CHECKPOINTS.has(params.checkpoint);

  // 0. Fail-closed if a linked promotion record could not be retrieved or is missing
  if (params.promotionIdExpected && !params.promotion) {
    issues.push({
      code: "promotion_not_approved",
      severity: "hold",
      message: params.promotionLookupError
        ? `Linked promotion (${params.promotionIdExpected}) could not be verified: ${params.promotionLookupError}`
        : `Linked promotion (${params.promotionIdExpected}) was not found or is inaccessible.`,
      recoveryAction:
        "Verify the linked promotion record or detach it before approving or publishing.",
    });
  }

  // 1. Promotion validity (applies to both general and product-specific offers)
  if (params.promotion) {
    const promo = params.promotion;
    if (!isPromotionDateValid(promo, referenceDateIso)) {
      issues.push({
        code: "promotion_expired",
        severity: "hold",
        message: `Linked promotion "${promo.title}" is outside its valid dates (${promo.start_date} to ${promo.end_date}) or marked expired.`,
        recoveryAction:
          "Place post on hold, edit copy to remove expired offer, or attach a valid approved promotion.",
      });
    }
    if (promo.approval_status === undefined && strictCheckpoint) {
      issues.push({
        code: "promotion_not_approved",
        severity: "hold",
        message: `Linked promotion "${promo.title}" is missing the required approval_status field; cannot verify business approval before publishing.`,
        recoveryAction:
          "Apply the closeout migration and verify explicit promotion approval before publishing.",
      });
    } else if (!isPromotionApproved(promo, { allowLegacyActive: !strictCheckpoint })) {
      issues.push({
        code: "promotion_not_approved",
        severity: "hold",
        message: `Linked promotion "${promo.title}" is not approved (${promo.approval_status ?? promo.status}).`,
        recoveryAction:
          "Obtain explicit business approval for this promotion before publishing.",
      });
    }
    if (
      promo.approved_selling_price != null &&
      params.advertisedPrice != null &&
      Math.abs(Number(promo.approved_selling_price) - params.advertisedPrice) > 0.01
    ) {
      issues.push({
        code: "advertised_price_invalid",
        severity: "hold",
        message: `Advertised price (${params.advertisedPrice}) does not match approved promotional selling price (${promo.approved_selling_price}).`,
        recoveryAction:
          "Update creative and caption to match the approved promotional selling price.",
      });
    }
  }

  // 1b. Fail-closed if an advertised price is attached without any SKU or approved promotional price
  if (
    params.advertisedPrice != null &&
    !isInventoryDependent &&
    !(
      params.promotion?.approved_selling_price != null &&
      Number(params.promotion.approved_selling_price) > 0
    )
  ) {
    issues.push({
      code: "advertised_price_invalid",
      severity: "hold",
      message: `Advertised price (${params.advertisedPrice}) cannot be verified without an authoritative SKU selling price or approved promotional price.`,
      recoveryAction:
        "Attach an approved promotional selling price or remove the unverified price claim.",
    });
  }

  // 2. Inventory checks (for SKU-linked / overstock content — always fail-closed on missing authoritative data)
  if (isInventoryDependent) {
    if (!params.sku || params.inventoryLookupError || !params.inventory) {
      issues.push({
        code: "inventory_lookup_failed",
        severity: "hold",
        message:
          params.inventoryLookupError ||
          (!params.sku
            ? "Overstock post is missing an authoritative SKU (migration field overstock_sku or linked product SKU unavailable)."
            : `Unable to retrieve live ERP inventory record for SKU ${params.sku}.`),
        recoveryAction:
          "Fail-closed: verify migration fields, ERP sync connectivity, and authoritative inventory before proceeding.",
      });
    } else {
      const inv = params.inventory;

      // 2a. Freshness
      const freshness = isInventorySyncStale(inv.lastSyncAt, maxStaleHours, now);
      if (freshness.stale) {
        issues.push({
          code: "inventory_data_stale",
          severity: "hold",
          message:
            freshness.reason ??
            `Inventory data for SKU ${inv.sku} is stale (older than ${maxStaleHours}h).`,
          recoveryAction:
            "Wait for the daily ERP sync (05:00 UTC) or verify connector sync status before proceeding.",
        });
      }

      // 2b. Discontinued / inactive product status
      if (inv.isDiscontinued || !inv.isActive) {
        issues.push({
          code: "product_discontinued",
          severity: "hold",
          message: `SKU ${inv.sku} is marked inactive or discontinued/do-not-buy in ERP.`,
          recoveryAction:
            "Cancel or archive this campaign concept; do not advertise discontinued inventory.",
        });
      }

      // 2c. Available local stock vs incoming pipeline stock
      const preorderAllowed = Boolean(
        params.promotion &&
          isPromotionApproved(params.promotion, { allowLegacyActive: true }) &&
          isPromotionDateValid(params.promotion, referenceDateIso) &&
          isPreorderPromotion(params.promotion)
      );

      if (inv.quantityAvailable <= 0) {
        if (inv.stockPosition > 0 && preorderAllowed) {
          // Explicitly approved preorder campaign covers incoming stock
        } else if (inv.stockPosition > 0) {
          issues.push({
            code: "incoming_stock_only_no_preorder",
            severity: "hold",
            message: `SKU ${inv.sku} has 0 local units available (${Math.round(inv.stockPosition)} incoming only) and no approved preorder campaign.`,
            recoveryAction:
              "Hold publication until local stock arrives or attach an approved preorder promotion.",
          });
        } else {
          issues.push({
            code: "inventory_unavailable",
            severity: "hold",
            message: `SKU ${inv.sku} is currently out of stock (0 available locally).`,
            recoveryAction:
              "Hold publication immediately; archive or replace with an in-stock product.",
          });
        }
      }

      // 2d. Distinguish "no longer qualifies as overstock" from "unavailable"
      if (params.isOverstockPost && inv.quantityAvailable > 0 && !inv.overstockEligible) {
        issues.push({
          code: "no_longer_overstock",
          severity: "warning",
          message: `SKU ${inv.sku} no longer qualifies as overstock (${inv.monthsOfCover != null ? `${inv.monthsOfCover.toFixed(1)} mo cover` : "below threshold"}), though ${Math.round(inv.quantityAvailable)} local units remain available.`,
          recoveryAction:
            "Operator review: product may still run as general product marketing, or cancel if overstock clearance is no longer needed.",
        });
      }

      // 2e. Authoritative selling price validation (NEVER landed cost)
      if (params.advertisedPrice != null) {
        if (params.advertisedPrice <= 0) {
          issues.push({
            code: "advertised_price_invalid",
            severity: "hold",
            message: `Advertised price (${params.advertisedPrice}) must be a positive selling price.`,
            recoveryAction: "Set an authoritative approved selling price or remove price from copy.",
          });
        } else if (
          inv.landedCostLocal != null &&
          inv.landedCostLocal > 0 &&
          Math.abs(params.advertisedPrice - inv.landedCostLocal) < 0.01 &&
          (!inv.sellingPrice || Math.abs(inv.sellingPrice - inv.landedCostLocal) > 0.01)
        ) {
          issues.push({
            code: "advertised_price_matches_landed_cost",
            severity: "hold",
            message: `Advertised price (${params.advertisedPrice}) matches internal landed cost (${inv.landedCostLocal}). Never advertise landed cost.`,
            recoveryAction:
              "Replace with verified customer-facing selling price or approved promotional price.",
          });
        } else if (
          !params.promotion?.approved_selling_price &&
          inv.sellingPrice != null &&
          inv.sellingPrice > 0 &&
          Math.abs(params.advertisedPrice - inv.sellingPrice) > 0.01
        ) {
          issues.push({
            code: "advertised_price_invalid",
            severity: "hold",
            message: `Advertised price (${params.advertisedPrice}) differs from ERP selling price (${inv.sellingPrice}) without an approved promotional override.`,
            recoveryAction:
              "Match ERP selling price or attach an approved promotion specifying the offer price.",
          });
        } else if (
          !params.promotion?.approved_selling_price &&
          (inv.sellingPrice == null || inv.sellingPrice <= 0)
        ) {
          issues.push({
            code: "advertised_price_invalid",
            severity: "hold",
            message: `No authoritative selling price exists in ERP or approved promotions for SKU ${inv.sku}; advertised price (${params.advertisedPrice}) cannot be verified.`,
            recoveryAction:
              "Remove unverified price from creative/caption or configure an approved promotional selling price.",
          });
        }
      }
    }
  }

  const hasHold = issues.some((i) => i.severity === "hold");
  const hasWarning = issues.some((i) => i.severity === "warning");

  const status: OfferValidationStatus = hasHold
    ? "held"
    : hasWarning
      ? "warning"
      : "valid";

  const summary =
    issues.length === 0
      ? "Inventory, freshness, pricing, and promotion checks passed."
      : issues.map((i) => i.message).join(" ");

  return {
    checkpoint: params.checkpoint,
    status,
    blocked: hasHold,
    sku: params.sku,
    issues,
    summary,
    validatedAt,
  };
}

/**
 * Fetch the latest successful ERP inventory sync timestamp from `public.connector_sync_status`
 * (read-only) with fallback to `public.item_costing.source_updated_at`.
 */
export async function getLastInventorySyncTimestamp(): Promise<string | null> {
  try {
    const admin = createAdminClient();
    const pub = admin.schema("public") as unknown as {
      from: (table: string) => {
        select: (cols: string) => {
          eq: (col: string, val: string) => {
            eq?: (col: string, val: string) => unknown;
            order: (col: string, opts: { ascending: boolean }) => {
              limit: (n: number) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>;
            };
          };
        };
      };
    };

    const syncRes = await (
      admin.schema("public") as unknown as {
        from: (t: string) => {
          select: (c: string) => {
            eq: (c: string, v: string) => {
              eq: (c: string, v: string) => {
                in: (c: string, v: string[]) => {
                  order: (c: string, o: { ascending: boolean }) => {
                    limit: (n: number) => Promise<{
                      data: Array<{ completed_at?: string | null }> | null;
                      error: { message: string } | null;
                    }>;
                  };
                };
              };
            };
          };
        };
      }
    )
      .from("connector_sync_status")
      .select("completed_at")
      .eq("tenant_id", "tropical-battery")
      .eq("status", "Success")
      .in("job_name", ["Inventory Balances Sync", "Item Costing Sync", "Products Sync"])
      .order("completed_at", { ascending: false })
      .limit(1);

    const completedAt = syncRes.data?.[0]?.completed_at;
    if (completedAt) return completedAt;

    const costRes = await pub
      .from("item_costing")
      .select("source_updated_at")
      .eq("tenant_id", "tropical-battery")
      .order("source_updated_at", { ascending: false })
      .limit(1);

    const fallbackTs = costRes.data?.[0]?.source_updated_at;
    return typeof fallbackTs === "string" ? fallbackTs : null;
  } catch {
    return null;
  }
}

/**
 * Read-only lookup of a single SKU's live inventory & pricing snapshot from `public.*`.
 */
export async function loadLiveInventoryValidationSnapshot(
  sku: string,
  cachedLastSyncAt?: string | null
): Promise<InventoryValidationSnapshot | null> {
  const admin = createAdminClient();
  const pub = admin.schema("public") as unknown as {
    from: (table: string) => {
      select: (cols: string) => {
        eq: (c: string, v: string) => {
          eq: (c: string, v: string) => {
            order?: (c: string, o: { ascending: boolean }) => {
              limit: (n: number) => Promise<{ data: Array<Record<string, unknown>> | null }>;
            };
            limit?: (n: number) => Promise<{ data: Array<Record<string, unknown>> | null }>;
            maybeSingle?: () => Promise<{ data: Record<string, unknown> | null }>;
          };
        };
      };
    };
  };

  const [prodRes, invRes, costRes, ruleRes, velRes, lastSyncAt] =
    await Promise.all([
      pub
        .from("products")
        .select("sku, name, is_active, selling_price")
        .eq("tenant_id", "tropical-battery")
        .eq("sku", sku)
        .maybeSingle!(),
      pub
        .from("mv_inventory_aggregates_by_sku")
        .select(
          "sku, quantity_on_hand, quantity_available, quantity_in_transit, quantity_in_bond, quantity_at_port, quantity_in_clearing"
        )
        .eq("tenant_id", "tropical-battery")
        .eq("sku", sku)
        .maybeSingle!(),
      pub
        .from("item_costing")
        .select(
          "sku, annual_demand_units, avg_daily_demand_units, current_cost_local, retail_price, source_updated_at"
        )
        .eq("tenant_id", "tropical-battery")
        .eq("sku", sku)
        .order!("source_updated_at", { ascending: false })
        .limit(1),
      pub
        .from("item_purchase_rules")
        .select("sku, rule_type")
        .eq("tenant_id", "tropical-battery")
        .eq("sku", sku)
        .limit!(5),
      pub
        .from("vw_sales_velocity")
        .select("sku, days_since_last_sale")
        .eq("tenant_id", "tropical-battery")
        .eq("sku", sku)
        .maybeSingle!(),
      cachedLastSyncAt !== undefined
        ? Promise.resolve(cachedLastSyncAt)
        : getLastInventorySyncTimestamp(),
    ]);

  const prodErr = (prodRes as { error?: { message: string } | null }).error;
  const invErr = (invRes as { error?: { message: string } | null }).error;
  const costErr = (costRes as { error?: { message: string } | null }).error;
  if (prodErr || invErr || costErr) {
    throw new Error(
      `Authoritative ERP lookup error for SKU ${sku}: ${prodErr?.message ?? invErr?.message ?? costErr?.message}`
    );
  }

  const prod = prodRes.data;
  if (!prod) return null;

  const inv = invRes.data ?? {};
  const cost = costRes.data?.[0] ?? {};
  const rules = ruleRes.data ?? [];
  const vel = velRes.data ?? {};

  const num = (v: unknown): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const optNum = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const quantityAvailable = num(inv.quantity_available);
  const quantityOnHand = num(inv.quantity_on_hand);
  const quantityAllocated = quantityOnHand - quantityAvailable;
  const quantityInPipeline =
    num(inv.quantity_in_transit) +
    num(inv.quantity_in_bond) +
    num(inv.quantity_at_port) +
    num(inv.quantity_in_clearing);
  const stockPosition = quantityOnHand - quantityAllocated + quantityInPipeline;

  const annualDemand = optNum(cost.annual_demand_units);
  const avgDailyDemand = optNum(cost.avg_daily_demand_units);
  const avgMonthlyDemand =
    annualDemand && annualDemand > 0
      ? annualDemand / 12
      : avgDailyDemand && avgDailyDemand > 0
        ? avgDailyDemand * 30.44
        : null;
  const monthsOfCover =
    avgMonthlyDemand && avgMonthlyDemand > 0
      ? stockPosition / avgMonthlyDemand
      : null;

  const isDiscontinued = rules.some(
    (r) => r.rule_type === "discontinue" || r.rule_type === "do_not_buy"
  );
  const daysSinceLastSale = optNum(vel.days_since_last_sale);
  const overstockEligible =
    !isDiscontinued &&
    annualDemand !== null &&
    annualDemand > 0 &&
    daysSinceLastSale !== null &&
    daysSinceLastSale <= 90 &&
    monthsOfCover !== null &&
    monthsOfCover > 6;

  // Authoritative customer-facing price (NEVER landed cost)
  const rawSelling = optNum(prod.selling_price) ?? optNum(cost.retail_price);
  const sellingPrice = rawSelling && rawSelling > 0 ? rawSelling : null;
  const landedCostLocal = optNum(cost.current_cost_local);

  return {
    sku,
    productName: typeof prod.name === "string" ? prod.name : null,
    isActive: prod.is_active !== false,
    isDiscontinued,
    quantityAvailable,
    stockPosition,
    monthsOfCover,
    overstockEligible,
    sellingPrice,
    landedCostLocal,
    lastSyncAt:
      lastSyncAt ??
      (typeof cost.source_updated_at === "string" ? cost.source_updated_at : null),
  };
}

/**
 * Resolve SKU + Promotion for a post and run live checkpoint validation.
 * When `persistHold` is true and validation returns `held`, updates the post
 * with hold metadata so Content Workspace surfaces the reason and recovery action.
 */
export async function validatePostAtCheckpoint(params: {
  post: Post;
  checkpoint: ValidationCheckpoint;
  persistHold?: boolean;
  maxStaleHours?: number;
}): Promise<OfferValidationResult> {
  const admin = createAdminClient();
  const post = params.post;
  const isOverstockPost = Boolean(
    post.overstock_recommendation_id ||
      post.overstock_selection_id ||
      post.overstock_sku
  );

  // Resolve SKU: prefer durable overstock_sku, then linked product_photo.sku,
  // then linked overstock_selection / overstock_recommendation SKU
  let sku = post.overstock_sku?.trim() || null;
  if (!sku && post.featured_product_id) {
    const { data: photo } = await admin
      .from("product_photos")
      .select("sku")
      .eq("id", post.featured_product_id)
      .eq("company_id", post.company_id)
      .maybeSingle();
    if (photo?.sku) sku = photo.sku;
  }
  if (!sku && (post.overstock_selection_id || post.overstock_recommendation_id)) {
    const lookupSelId = post.overstock_selection_id ?? post.overstock_recommendation_id!;
    const { data: sel } = await admin
      .from("overstock_selections")
      .select("skus")
      .eq("id", lookupSelId)
      .eq("company_id", post.company_id)
      .maybeSingle();
    if (sel?.skus?.[0]) sku = sel.skus[0];
  }

  let promotion: Promotion | null = null;
  let promotionLookupError: string | null = null;
  if (post.promotion_id) {
    const { data: promo, error: promoErr } = await admin
      .from("promotions")
      .select("*")
      .eq("id", post.promotion_id)
      .eq("company_id", post.company_id)
      .maybeSingle();
    if (promoErr) {
      promotionLookupError = promoErr.message;
    } else if (promo) {
      promotion = promo as Promotion;
    }
  }

  // Non-inventory, non-promotion, non-priced regular posts pass without ERP lookup
  if (
    !sku &&
    !isOverstockPost &&
    !promotion &&
    !post.promotion_id &&
    post.advertised_price == null
  ) {
    return {
      checkpoint: params.checkpoint,
      status: "valid",
      blocked: false,
      sku: null,
      issues: [],
      summary: "No inventory, price claim, or promotional offer attached.",
      validatedAt: new Date().toISOString(),
    };
  }

  let inventory: InventoryValidationSnapshot | null = null;
  let lookupError: string | null = null;
  if (sku) {
    try {
      inventory = await loadLiveInventoryValidationSnapshot(sku);
    } catch (err) {
      lookupError =
        err instanceof Error ? err.message : "Inventory lookup failed.";
    }
  }

  let referenceDateIso: string | undefined;
  if (post.run_id && promotion?.is_uat === true) {
    const { data: runRow } = await admin
      .from("content_runs")
      .select("week_start")
      .eq("id", post.run_id)
      .eq("company_id", post.company_id)
      .maybeSingle();
    if (runRow?.week_start && runRow.week_start >= "2099-01-01") {
      referenceDateIso = runRow.week_start;
    }
  }

  const result = evaluateInventoryAndOfferValidation({
    checkpoint: params.checkpoint,
    sku,
    isOverstockPost,
    inventory,
    inventoryLookupError: lookupError,
    promotion,
    promotionIdExpected: post.promotion_id ?? null,
    promotionLookupError,
    advertisedPrice: post.advertised_price ?? null,
    maxStaleHours: params.maxStaleHours,
    referenceDateIso,
  });

  if (params.persistHold && result.status !== "valid") {
    const holdUpdate: Record<string, unknown> = {
      offer_validation_status: result.status,
      offer_validation_reason: result.summary,
      offer_validated_at: result.validatedAt,
      updated_at: result.validatedAt,
    };
    if (result.blocked) {
      holdUpdate.error_message = `[OFFER_HOLD:${params.checkpoint}] ${result.summary}`;
    }

    const attempt = await admin
      .from("posts")
      .update(holdUpdate as never)
      .eq("id", post.id);

    if (
      attempt.error &&
      /offer_validation_/i.test(attempt.error.message) &&
      result.blocked
    ) {
      // Pre-migration fallback: persist hold reason into error_message
      await admin
        .from("posts")
        .update({
          error_message: `[OFFER_HOLD:${params.checkpoint}] ${result.summary}`,
          updated_at: result.validatedAt,
        })
        .eq("id", post.id);
    }
  }

  return result;
}
