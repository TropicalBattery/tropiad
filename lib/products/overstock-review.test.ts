import { describe, expect, it } from "vitest";

import { computeObservedOverstockMovement } from "@/lib/overstock/performance";
import {
  isPhase3ControlledUatAllowlistedSku,
  OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS,
} from "@/lib/phase3-uat/product-allowlist";
import { sanitizeConfirmedPhotoDescription } from "@/lib/products/match-inventory";
import { enrichAndPrioritizeOverstockPhotos } from "@/lib/products/overstock-review";
import type { ProductPhoto } from "@/lib/supabase/types";
import { catalogFromProductPhotos } from "@/lib/video/programmatic/assets";
import { buildStoryboardFromMarketingConcept } from "@/lib/video/programmatic/concept-storyboard";

function makePhoto(
  overrides: Partial<ProductPhoto> & { id: string; name: string }
): ProductPhoto {
  return {
    id: overrides.id,
    company_id: "comp-1",
    name: overrides.name,
    description: null,
    photo_url: overrides.photo_url ?? "https://cdn.example.com/photo.png",
    sku: overrides.sku ?? null,
    suggested_sku: overrides.suggested_sku ?? null,
    match_status: overrides.match_status ?? "suggested",
    match_confidence: overrides.match_confidence ?? "high",
    match_notes: null,
    original_filename: null,
    original_storage_path: null,
    optimized_storage_path: null,
    optimized_url: overrides.optimized_url ?? null,
    thumbnail_storage_path: null,
    thumbnail_url: null,
    width: 800,
    height: 800,
    mime_type: "image/png",
    processing_status: "ready",
    processing_error: null,
    role: "primary",
    active: overrides.active ?? false,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  } as unknown as ProductPhoto;
}

describe("Overstock Product Photo Prioritization & Controlled UAT Candidates", () => {
  it("prioritizes overstock-matched photos and tags Candidates A (96MP810L) & B (96M918L) without auto-confirming", () => {
    const scoredItems = [
      {
        sku: "96MP810L",
        product_name: "ECONO 12V Battery",
        category: "Automotive",
        quantity_available: 531,
        months_of_cover: 7.3,
        excess_units: 350,
        excess_value_local: 4_800_000,
        opportunity_score: 88,
        rank: 1,
      },
      {
        sku: "96M918L",
        product_name: "DIN-66 12V Battery",
        category: "Automotive",
        quantity_available: 114,
        months_of_cover: 28.5,
        excess_units: 100,
        excess_value_local: 2_100_000,
        opportunity_score: 79,
        rank: 2,
      },
    ];

    const photos: ProductPhoto[] = [
      makePhoto({
        id: "non-overstock",
        name: "Random Accessory",
        suggested_sku: "OTHER-1",
        match_status: "unmatched",
      }),
      makePhoto({
        id: "ff7caa12-8d0c-4d63-8380-38d62c9d011a",
        name: "DIN-66 Photo",
        suggested_sku: "96M918L",
        match_status: "suggested",
        match_confidence: "medium",
        active: false,
      }),
      makePhoto({
        id: "c2f4431b-2b00-441c-913b-0e51f5631329",
        name: "ECONO Photo",
        suggested_sku: "96MP810L",
        match_status: "suggested",
        match_confidence: "high",
        active: false,
      }),
    ];

    const result = enrichAndPrioritizeOverstockPhotos(photos, scoredItems);
    expect(result.overstockPriorityCount).toBe(2);
    expect(result.photos[0].overstock?.uatCandidateLabel).toBe("Candidate A");
    expect(result.photos[0].match_status).toBe("suggested"); // Never auto-confirmed!
    expect(result.photos[0].active).toBe(false); // Never auto-activated!
    expect(result.photos[1].overstock?.uatCandidateLabel).toBe("Candidate B");
    expect(result.photos[2].overstock).toBeNull();
  });

  it("gates Overstock UAT Candidate SKUs behind OVERSTOCK_CONTROLLED_UAT flag", () => {
    expect(OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS).toContain("96MP810L");
    expect(OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS).toContain("96M918L");

    const prev = process.env.OVERSTOCK_CONTROLLED_UAT;
    try {
      delete process.env.OVERSTOCK_CONTROLLED_UAT;
      expect(isPhase3ControlledUatAllowlistedSku("96MP810L")).toBe(false);
      expect(isPhase3ControlledUatAllowlistedSku("96M918L")).toBe(false);
      process.env.OVERSTOCK_CONTROLLED_UAT = "true";
      expect(isPhase3ControlledUatAllowlistedSku("96MP810L")).toBe(true);
      expect(isPhase3ControlledUatAllowlistedSku("96M918L")).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.OVERSTOCK_CONTROLLED_UAT;
      else process.env.OVERSTOCK_CONTROLLED_UAT = prev;
    }
  });

  it("strips stale suggested-match / pending-confirmation descriptions from confirmed photos", () => {
    expect(
      sanitizeConfirmedPhotoDescription(
        "Suggested match — confirm before advertising use."
      )
    ).toBeNull();
    expect(
      sanitizeConfirmedPhotoDescription(
        "High-confidence deterministic suggestion — confirm before advertising use."
      )
    ).toBeNull();
    expect(
      sanitizeConfirmedPhotoDescription(
        "12V 850 CCA sealed automotive battery with top posts."
      )
    ).toBe("12V 850 CCA sealed automotive battery with top posts.");
  });
});

describe("V3 Video Product Asset Injection & Missing-Photo Fallback", () => {
  it("injects confirmed featured_product_id into V3 storyboard scenes when present in catalog", () => {
    const catalog = catalogFromProductPhotos([
      {
        id: "c2f4431b-2b00-441c-913b-0e51f5631329",
        public_url: "https://cdn.example.com/econo-96mp810l.png",
        sku: "96MP810L",
      },
    ]);

    const board = buildStoryboardFromMarketingConcept({
      concept:
        "Dependable daily starts with ECONO 12V Battery — built for Jamaica's roads.",
      headline: "ECONO 12V Battery",
      catalog,
      featuredProductAssetId: "product-c2f4431b-2b00-441c-913b-0e51f5631329",
      featuredProductName: "ECONO 12V Battery",
    });

    expect(
      board.assets.some(
        (a) => a.id === "product-c2f4431b-2b00-441c-913b-0e51f5631329"
      )
    ).toBe(true);
    const hasProductLayer = board.scenes.some((s) =>
      s.layers.some(
        (l) =>
          l.type === "product" &&
          l.assetId === "product-c2f4431b-2b00-441c-913b-0e51f5631329"
      )
    );
    expect(hasProductLayer).toBe(true);
  });

  it("omits product layers (uses educational/lifestyle direction) when no confirmed product photo exists", () => {
    const board = buildStoryboardFromMarketingConcept({
      concept:
        "How to spot weak cranking power before your morning commute stalls.",
      headline: "Spot battery fatigue early",
      featuredProductAssetId: null,
    });

    const hasProductLayer = board.scenes.some((s) =>
      s.layers.some((l) => l.type === "product")
    );
    expect(hasProductLayer).toBe(false);
  });
});

describe("Overstock Performance Reporting (Observed Movement + Replenishment Detection)", () => {
  it("computes pre/post deltas and flags replenishment/transfers cleanly", () => {
    const normal = computeObservedOverstockMovement({
      windowDays: 14,
      baselineAvailableQty: 200,
      currentAvailableQty: 172,
      baselineMonthsOfCover: 12.0,
      currentMonthsOfCover: 8.5,
      baselineExcessValueJmd: 2_000_000,
      currentExcessValueJmd: 1_650_000,
      salesUnitsBefore: 14,
      salesUnitsAfter: 28,
    });
    expect(normal.velocityBeforePerDay).toBe(1);
    expect(normal.velocityAfterPerDay).toBe(2);
    expect(normal.velocityDeltaPct).toBe(100);
    expect(normal.monthsOfCoverDelta).toBe(-3.5);
    expect(normal.excessValueDeltaJmd).toBe(-350_000);
    expect(normal.replenishmentOrTransferDetected).toBe(false);
    expect(normal.movementNote).toContain("Observed movement only");

    const replenished = computeObservedOverstockMovement({
      windowDays: 14,
      baselineAvailableQty: 100,
      currentAvailableQty: 250, // stock increased despite post sales -> replenishment!
      baselineMonthsOfCover: 8,
      currentMonthsOfCover: 15,
      baselineExcessValueJmd: 1_000_000,
      currentExcessValueJmd: 2_200_000,
      salesUnitsBefore: 10,
      salesUnitsAfter: 20,
    });
    expect(replenished.replenishmentOrTransferDetected).toBe(true);
    expect(replenished.movementNote).toContain("replenishment");
  });
});
