import type { MarketingReadinessResult } from "@/lib/overstock/readiness";
import type { OverstockItem } from "@/lib/queries/overstock";

export type ReadyForMarketingProduct = {
  sku: string;
  productName: string;
  quantityAvailable: number;
  stockPosition: number;
  monthsOfCover: number;
  excessUnits: number;
  excessValueLocal: number;
  opportunityScore: number | null;
  rank: number | null;
};

/**
 * Marketing-ready overstock products: confirmed active photograph, live
 * overstock eligibility, and no queue, campaign, or other readiness block.
 * SKUs are never hardcoded; the list follows current inventory and photos.
 */
export function selectReadyForMarketingProducts(params: {
  items: OverstockItem[];
  readinessBySku: Record<string, Pick<MarketingReadinessResult, "state">>;
  scoreBySku?: Record<string, { opportunityScore: number; rank: number }>;
}): ReadyForMarketingProduct[] {
  const ready: ReadyForMarketingProduct[] = [];

  for (const item of params.items) {
    const skuKey = item.sku.trim().toUpperCase();
    if (!skuKey) continue;
    if (params.readinessBySku[skuKey]?.state !== "ready_for_marketing") {
      continue;
    }
    const score = params.scoreBySku?.[skuKey];
    ready.push({
      sku: item.sku,
      productName: item.product_name,
      quantityAvailable: item.quantity_available,
      stockPosition: item.stock_position ?? item.quantity_available,
      monthsOfCover: item.months_of_cover,
      excessUnits: item.excess_units,
      excessValueLocal: item.excess_value_local,
      opportunityScore: score?.opportunityScore ?? null,
      rank: score?.rank ?? null,
    });
  }

  ready.sort((left, right) => {
    const leftScore = left.opportunityScore ?? -1;
    const rightScore = right.opportunityScore ?? -1;
    if (rightScore !== leftScore) return rightScore - leftScore;
    if (right.excessValueLocal !== left.excessValueLocal) {
      return right.excessValueLocal - left.excessValueLocal;
    }
    return left.sku.localeCompare(right.sku);
  });

  return ready;
}
