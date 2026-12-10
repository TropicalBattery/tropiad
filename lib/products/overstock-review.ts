/**
 * Overstock-prioritized Product Photograph review enrichment.
 *
 * Surfaces suggested/ambiguous product photos associated with eligible overstock
 * SKUs (including UAT Candidates A & B: 96MP810L and 96M918L) alongside live
 * inventory description, available stock, months of cover, and opportunity score.
 *
 * Never auto-confirms or auto-activates production photographs.
 */
import { isOverstockUatCandidatePhoto } from "@/lib/overstock/config";
import { scoreOverstockCandidates } from "@/lib/overstock/score";
import { getOverstockScoringCandidates } from "@/lib/queries/overstock";
import type { ProductPhoto } from "@/lib/supabase/types";

export type OverstockPhotoEnrichment = {
  sku: string;
  inventoryDescription: string;
  category: string | null;
  quantityAvailable: number;
  monthsOfCover: number;
  excessUnits: number;
  excessValueLocal: number;
  opportunityScore: number | null;
  overstockRank: number | null;
  isOverstockPriority: boolean;
  uatCandidateLabel: string | null;
};

export type EnrichedProductPhoto = ProductPhoto & {
  overstock: OverstockPhotoEnrichment | null;
};

/**
 * Pure helper to enrich and prioritize photos matching eligible overstock SKUs.
 */
export function enrichAndPrioritizeOverstockPhotos(
  photos: ProductPhoto[],
  scoredItems: Array<{
    sku: string;
    product_name: string;
    category: string | null;
    quantity_available: number;
    months_of_cover: number;
    excess_units: number;
    excess_value_local: number;
    opportunity_score: number;
    rank: number;
  }>
): {
  photos: EnrichedProductPhoto[];
  overstockPriorityCount: number;
} {
  const bySku = new Map(
    scoredItems.map((item) => [item.sku.trim().toUpperCase(), item])
  );

  let overstockPriorityCount = 0;

  const enriched: EnrichedProductPhoto[] = photos.map((photo) => {
    const candidateSku = (photo.sku || photo.suggested_sku || "").trim();
    const hit = candidateSku ? bySku.get(candidateSku.toUpperCase()) : undefined;
    const uatCandidate = isOverstockUatCandidatePhoto(photo.id);

    if (!hit) {
      return {
        ...photo,
        overstock: uatCandidate
          ? {
              sku: uatCandidate.sku,
              inventoryDescription: uatCandidate.productName,
              category: null,
              quantityAvailable: 0,
              monthsOfCover: 0,
              excessUnits: 0,
              excessValueLocal: 0,
              opportunityScore: null,
              overstockRank: null,
              isOverstockPriority: photo.match_status !== "confirmed",
              uatCandidateLabel: uatCandidate.label,
            }
          : null,
      };
    }

    const isPriority =
      photo.match_status === "suggested" ||
      photo.match_status === "ambiguous" ||
      (photo.match_status === "confirmed" && !photo.active);

    if (isPriority) {
      overstockPriorityCount += 1;
    }

    return {
      ...photo,
      overstock: {
        sku: hit.sku,
        inventoryDescription: hit.product_name,
        category: hit.category,
        quantityAvailable: hit.quantity_available,
        monthsOfCover: Number(hit.months_of_cover.toFixed(1)),
        excessUnits: Math.round(hit.excess_units),
        excessValueLocal: Math.round(hit.excess_value_local),
        opportunityScore: hit.opportunity_score,
        overstockRank: hit.rank,
        isOverstockPriority: isPriority,
        uatCandidateLabel: uatCandidate?.label ?? null,
      },
    };
  });

  // Sort: UAT candidates first, then unconfirmed overstock priority by opportunity score DESC,
  // then remaining photos preserving existing order.
  enriched.sort((a, b) => {
    const uatA = a.overstock?.uatCandidateLabel ? 1 : 0;
    const uatB = b.overstock?.uatCandidateLabel ? 1 : 0;
    if (uatB !== uatA) return uatB - uatA;

    const prioA = a.overstock?.isOverstockPriority ? 1 : 0;
    const prioB = b.overstock?.isOverstockPriority ? 1 : 0;
    if (prioB !== prioA) return prioB - prioA;

    const scoreA = a.overstock?.opportunityScore ?? -1;
    const scoreB = b.overstock?.opportunityScore ?? -1;
    if (scoreB !== scoreA) return scoreB - scoreA;

    return 0;
  });

  return { photos: enriched, overstockPriorityCount };
}

export async function enrichPhotosWithLiveOverstock(
  companyId: string,
  photos: ProductPhoto[]
): Promise<{
  photos: EnrichedProductPhoto[];
  overstockPriorityCount: number;
}> {
  try {
    const candidates = await getOverstockScoringCandidates(companyId);
    const scored = scoreOverstockCandidates(candidates);
    return enrichAndPrioritizeOverstockPhotos(photos, scored);
  } catch (err) {
    console.warn(
      "[overstock-photo-review] Live overstock enrichment failed:",
      err instanceof Error ? err.message : err
    );
    return {
      photos: photos.map((p) => ({ ...p, overstock: null })),
      overstockPriorityCount: 0,
    };
  }
}
