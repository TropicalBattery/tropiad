/**
 * Promotions coordination with inventory-driven Overstock marketing.
 *
 * Pure coordination & conflict detection functions + DB helpers.
 * Rules:
 *  - Supports general brand promotions and product-specific SKU promotions.
 *  - Never invents discounts, selling prices, savings claims, or conditions.
 *  - Never automatically creates or activates promotions without business approval.
 *  - Combines an approved product promotion + overstock SKU into ONE coordinated
 *    concept instead of creating duplicate ads.
 */
import type { Promotion } from "@/lib/supabase/types";

export type PromotionScope = "general" | "product";
export type PromotionApprovalStatus = "draft" | "approved" | "paused" | "expired";

export type PromotionConflictKind =
  | "overlapping_sku_promotions"
  | "unapproved_promotion_on_overstock_sku"
  | "expired_promotion_attached"
  | "missing_offer_details";

export type PromotionConflict = {
  kind: PromotionConflictKind;
  sku: string | null;
  promotionIds: string[];
  severity: "warning" | "blocking";
  message: string;
  recommendedAction: string;
};

export type CoordinatedSkuPromotion = {
  sku: string;
  promotion: Promotion;
  summary: string;
  isPreorder: boolean;
};

export type PromotionCoordinationResult = {
  /** Approved, date-valid promotions matched to overstock SKUs (1 coordinated concept each). */
  coordinatedBySku: Record<string, CoordinatedSkuPromotion>;
  /** General brand promotions that remain separate (not duplicating SKU-specific overstock ads). */
  generalPromotions: Promotion[];
  /** Product-specific promotions for non-overstock SKUs. */
  otherProductPromotions: Promotion[];
  /** Detected conflicts requiring operator review. */
  conflicts: PromotionConflict[];
};

function normSku(sku: string): string {
  return sku.trim().toUpperCase();
}

export function getPromotionScope(promo: Promotion): PromotionScope {
  if (promo.scope === "product") return "product";
  if (Array.isArray(promo.target_skus) && promo.target_skus.length > 0) {
    return "product";
  }
  return "general";
}

export function getPromotionTargetSkus(promo: Promotion): string[] {
  if (!Array.isArray(promo.target_skus)) return [];
  return Array.from(
    new Set(promo.target_skus.map((s) => s.trim()).filter(Boolean))
  );
}

/**
 * Determine whether a promotion has explicit business approval.
 * Pre-migration rows without `approval_status` are treated conservatively:
 * only rows explicitly marked `approved` (or legacy rows with `approval_status === undefined`
 * and `status === 'active'` when allowLegacyActive is true) are eligible.
 */
export function isPromotionApproved(
  promo: Promotion,
  options?: { allowLegacyActive?: boolean }
): boolean {
  if (promo.approval_status !== undefined) {
    return promo.approval_status === "approved";
  }
  return Boolean(options?.allowLegacyActive && promo.status === "active");
}

export function isPromotionDateValid(
  promo: Pick<Promotion, "start_date" | "end_date" | "status">,
  referenceDateIso: string
): boolean {
  if (promo.status === "expired") return false;
  const datePart = referenceDateIso.slice(0, 10);
  return promo.start_date <= datePart && promo.end_date >= datePart;
}

export function isPreorderPromotion(promo: Promotion): boolean {
  const blob = `${promo.title} ${promo.description ?? ""} ${promo.conditions ?? ""} ${promo.approved_copy ?? ""}`.toLowerCase();
  return /pre-?order|reserve now|incoming stock/.test(blob);
}

export function formatApprovedPromotionSummary(promo: Promotion): string {
  const parts: string[] = [promo.title];
  if (promo.approved_selling_price != null && Number(promo.approved_selling_price) > 0) {
    const currency = promo.currency || "JMD";
    parts.push(
      `Approved price: ${currency} ${Number(promo.approved_selling_price).toLocaleString()}`
    );
  }
  if (promo.discount_value) {
    parts.push(`Approved offer: ${promo.discount_value}`);
  }
  if (promo.promo_code) {
    parts.push(`Code: ${promo.promo_code}`);
  }
  if (promo.conditions) {
    parts.push(`Conditions: ${promo.conditions}`);
  }
  if (promo.approved_copy) {
    parts.push(`Approved copy: "${promo.approved_copy}"`);
  }
  parts.push(`Valid ${promo.start_date} to ${promo.end_date}`);
  return parts.join(" | ");
}

/**
 * Pure conflict detection and Overstock + Promotions coordination engine.
 */
export function coordinatePromotionsWithOverstock(params: {
  promotions: Promotion[];
  overstockSkus: string[];
  referenceDateIso: string;
  allowLegacyActive?: boolean;
}): PromotionCoordinationResult {
  const overstockSet = new Set(params.overstockSkus.map(normSku));
  const coordinatedBySku: Record<string, CoordinatedSkuPromotion> = {};
  const generalPromotions: Promotion[] = [];
  const otherProductPromotions: Promotion[] = [];
  const conflicts: PromotionConflict[] = [];

  // Track active/approved product promotions per SKU to detect overlapping conflicts
  const approvedBySku = new Map<string, Promotion[]>();
  const unapprovedBySku = new Map<string, Promotion[]>();

  for (const promo of params.promotions) {
    const scope = getPromotionScope(promo);
    const dateValid = isPromotionDateValid(promo, params.referenceDateIso);
    const approved = isPromotionApproved(promo, {
      allowLegacyActive: params.allowLegacyActive,
    });

    if (scope === "product") {
      const skus = getPromotionTargetSkus(promo);
      for (const sku of skus) {
        const key = normSku(sku);
        if (!dateValid) {
          if (overstockSet.has(key) && promo.status !== "expired") {
            conflicts.push({
              kind: "expired_promotion_attached",
              sku,
              promotionIds: [promo.id],
              severity: "warning",
              message: `Promotion "${promo.title}" for SKU ${sku} is outside its active window (${promo.start_date} to ${promo.end_date}).`,
              recommendedAction:
                "Mark promotion expired or update dates with business approval before featuring.",
            });
          }
          continue;
        }

        if (!approved) {
          if (overstockSet.has(key)) {
            const list = unapprovedBySku.get(key) ?? [];
            list.push(promo);
            unapprovedBySku.set(key, list);
          }
          continue;
        }

        // Check for incomplete offer details on approved product promos
        if (
          !promo.discount_value &&
          !promo.approved_selling_price &&
          !promo.approved_copy &&
          !promo.description
        ) {
          conflicts.push({
            kind: "missing_offer_details",
            sku,
            promotionIds: [promo.id],
            severity: "warning",
            message: `Approved promotion "${promo.title}" for SKU ${sku} has no approved copy, discount value, or selling price.`,
            recommendedAction:
              "Add approved promotional copy or selling price so creatives do not invent claims.",
          });
        }

        const list = approvedBySku.get(key) ?? [];
        list.push(promo);
        approvedBySku.set(key, list);
      }

      if (
        dateValid &&
        approved &&
        !skus.some((s) => overstockSet.has(normSku(s)))
      ) {
        otherProductPromotions.push(promo);
      }
    } else if (dateValid && approved) {
      generalPromotions.push(promo);
    }
  }

  for (const [skuKey, unapprovedList] of Array.from(unapprovedBySku.entries())) {
    conflicts.push({
      kind: "unapproved_promotion_on_overstock_sku",
      sku: skuKey,
      promotionIds: unapprovedList.map((p: Promotion) => p.id),
      severity: "blocking",
      message: `Overstock SKU ${skuKey} has ${unapprovedList.length} draft/unapproved promotion(s): ${unapprovedList.map((p: Promotion) => `"${p.title}"`).join(", ")}.`,
      recommendedAction:
        "Review and explicitly approve or pause the promotion before queueing this overstock SKU.",
    });
  }

  for (const [skuKey, approvedList] of Array.from(approvedBySku.entries())) {
    if (approvedList.length > 1) {
      conflicts.push({
        kind: "overlapping_sku_promotions",
        sku: skuKey,
        promotionIds: approvedList.map((p: Promotion) => p.id),
        severity: "blocking",
        message: `SKU ${skuKey} has ${approvedList.length} overlapping approved promotions (${approvedList.map((p: Promotion) => `"${p.title}"`).join(", ")}).`,
        recommendedAction:
          "Pause or expire the lower-priority promotion so only one approved offer runs for this SKU.",
      });
    }

    if (overstockSet.has(skuKey)) {
      // Deterministically pick earliest start_date (then id) as coordinated promo if no conflict blocks it
      const sorted = [...approvedList].sort(
        (a, b) =>
          a.start_date.localeCompare(b.start_date) || a.id.localeCompare(b.id)
      );
      const primary = sorted[0]!;
      coordinatedBySku[skuKey] = {
        sku: skuKey,
        promotion: primary,
        summary: formatApprovedPromotionSummary(primary),
        isPreorder: isPreorderPromotion(primary),
      };
    }
  }

  return {
    coordinatedBySku,
    generalPromotions,
    otherProductPromotions,
    conflicts,
  };
}

/**
 * Build prompt instructions that combine coordinated overstock + approved promotion
 * opportunities into ONE customer-facing concept while forbidding invented offers
 * and internal stock exposure disclosure.
 */
export function buildCoordinatedPromotionsPromptSection(params: {
  generalPromotions: Promotion[];
  otherProductPromotions: Promotion[];
  coordinatedOverstockPromos: CoordinatedSkuPromotion[];
}): string {
  const sections: string[] = [];

  if (params.generalPromotions.length > 0) {
    const lines = params.generalPromotions.map(
      (p) => `- ${formatApprovedPromotionSummary(p)}`
    );
    sections.push(
      `Approved general brand promotions this week (feature naturally in regular concepts; do not duplicate SKU-specific overstock ads):\n${lines.join("\n")}`
    );
  }

  if (params.otherProductPromotions.length > 0) {
    const lines = params.otherProductPromotions.map(
      (p) =>
        `- [SKUs: ${getPromotionTargetSkus(p).join(", ")}] ${formatApprovedPromotionSummary(p)}`
    );
    sections.push(
      `Approved product-specific promotions (non-overstock SKUs):\n${lines.join("\n")}`
    );
  }

  if (params.coordinatedOverstockPromos.length > 0) {
    const lines = params.coordinatedOverstockPromos.map(
      (c) => `- SKU ${c.sku}: ${c.summary}`
    );
    sections.push(
      `Coordinated Overstock + Approved Promotion offers (IMPORTANT: combine each overstock SKU and its approved promotion into ONE unified concept — do NOT create separate overstock and promotion ads for the same SKU):\n${lines.join("\n")}`
    );
  }

  if (sections.length === 0) return "";

  sections.push(
    "Strict promotional & pricing rules:\n- Use ONLY the approved discounts, selling prices, promo codes, and conditions listed above.\n- NEVER invent discounts, savings percentages, selling prices, or warranty claims.\n- NEVER disclose internal excess stock counts, overstock status, inventory valuation, or landed cost in customer-facing copy."
  );

  return `\n\n${sections.join("\n\n")}`;
}
