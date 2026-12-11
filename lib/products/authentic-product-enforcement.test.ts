import { describe, expect, it } from "vitest";

import {
  AuthenticProductMixValidationError,
  computeMinimumAuthenticProductTarget,
  pickRegularSlotsForProductReplacement,
  selectEligibleAuthenticProductCandidates,
  validateRegularAuthenticProductMix,
} from "@/lib/products/authentic-product-enforcement";

describe("Application-level authentic product marketing enforcement", () => {
  const samplePhotos = [
    {
      id: "p1",
      name: "Battery 96MP805L",
      sku: "96MP805L",
      role: "primary",
      active: true,
      match_status: "confirmed",
    },
    {
      id: "p2",
      name: "Battery 96MP810L",
      sku: "96MP810L",
      role: "primary",
      active: true,
      match_status: "confirmed",
    },
    {
      id: "p3",
      name: "Battery 96M918L",
      sku: "96M918L",
      role: "primary",
      active: true,
      match_status: "confirmed",
    },
    {
      id: "p4",
      name: "Inactive Confirmed",
      sku: "BFCB24X10-OZ-DOT4",
      role: "primary",
      active: false,
      match_status: "confirmed",
    },
    {
      id: "p5",
      name: "Suggested Only",
      sku: "SUG-001",
      role: "primary",
      active: true,
      match_status: "suggested",
    },
  ];

  it("computes minimum targets accurately (0 -> 0, 1 -> 1, 2+ -> 2)", () => {
    expect(computeMinimumAuthenticProductTarget(0)).toBe(0);
    expect(computeMinimumAuthenticProductTarget(1)).toBe(1);
    expect(computeMinimumAuthenticProductTarget(2)).toBe(2);
    expect(computeMinimumAuthenticProductTarget(10)).toBe(2);
  });

  it("selects only confirmed active photos, excludes overstock SKUs, and prioritizes non-recently-featured SKUs", () => {
    const candidates = selectEligibleAuthenticProductCandidates({
      photos: samplePhotos,
      recentSkus: new Set(["96MP805L"]),
      excludeSkus: new Set(["96M918L"]),
    });

    expect(candidates.map((c) => c.sku)).toEqual(["96MP810L", "96MP805L"]);
    expect(candidates[0].recentlyFeatured).toBe(false);
    expect(candidates[1].recentlyFeatured).toBe(true);
  });

  it("fails validation when Claude returns fewer than 2 distinct authentic product Image ads despite 2+ confirmed active SKUs", () => {
    const candidates = selectEligibleAuthenticProductCandidates({
      photos: samplePhotos,
      recentSkus: new Set(["96MP805L"]),
    });
    const skuById = new Map(
      samplePhotos
        .filter((p) => p.active && p.match_status === "confirmed" && p.sku)
        .map((p) => [p.id, p.sku!] as const)
    );

    // Claude ignored prompt and returned 0 authentic product concepts
    const regularPosts = [
      { index: 0, content_type: "Image", content_category: "promotional", featured_product_id: null, production_mode: "freeform_generation" },
      { index: 1, content_type: "Video", content_category: "lifestyle", featured_product_id: null, production_mode: "freeform_generation" },
      { index: 2, content_type: "Carousel", content_category: "educational", featured_product_id: null, production_mode: "template_based" },
      { index: 3, content_type: "Image", content_category: "educational", featured_product_id: null, production_mode: "template_based" },
      { index: 4, content_type: "Image", content_category: "promotional", featured_product_id: null, production_mode: "freeform_generation" },
      { index: 5, content_type: "Image", content_category: "engagement", featured_product_id: null, production_mode: "freeform_generation" },
      { index: 6, content_type: "Image", content_category: "behind_the_scenes", featured_product_id: null, production_mode: "freeform_generation" },
    ];

    const validation = validateRegularAuthenticProductMix({
      regularPosts,
      eligibleCandidates: candidates,
      confirmedActivePhotoSkuById: skuById,
    });

    expect(validation.ok).toBe(false);
    expect(validation.targetCount).toBe(2);
    expect(validation.actualCount).toBe(0);
    expect(validation.missingCount).toBe(2);
    // Non-recent SKUs suggested first (96M918L, 96MP810L before recent 96MP805L)
    expect(validation.suggestedNextCandidates.map((c) => c.sku)).toEqual([
      "96M918L",
      "96MP810L",
    ]);

    // Replacement picker prefers Image promotional slots (0, 4) and preserves Video/Carousel
    const replaceSlots = pickRegularSlotsForProductReplacement({
      regularPosts,
      validProductIndices: validation.validIndices,
      count: validation.missingCount,
    });
    expect(replaceSlots).toEqual([0, 4]);

    const err = new AuthenticProductMixValidationError(validation);
    expect(err.message).toContain("Expected at least 2 distinct authentic product-focused Image concept(s)");
  });

  it("rejects duplicate SKU repetition across both regular product slots when 2+ distinct SKUs exist", () => {
    const candidates = selectEligibleAuthenticProductCandidates({
      photos: samplePhotos,
      recentSkus: new Set(),
    });
    const skuById = new Map([
      ["p1", "96MP805L"],
      ["p2", "96MP810L"],
      ["p3", "96M918L"],
    ]);

    const duplicateSkuPosts = [
      { index: 0, content_type: "Image", content_category: "promotional", featured_product_id: "p1", production_mode: "protected_product" },
      { index: 1, content_type: "Image", content_category: "promotional", featured_product_id: "p1", production_mode: "protected_product" },
    ];

    const result = validateRegularAuthenticProductMix({
      regularPosts: duplicateSkuPosts,
      eligibleCandidates: candidates,
      confirmedActivePhotoSkuById: skuById,
    });

    expect(result.ok).toBe(false);
    expect(result.distinctSkuCount).toBe(1);
    expect(result.missingCount).toBe(1);
    expect(result.suggestedNextCandidates.map((c) => c.sku)).toEqual(["96M918L"]);
  });

  it("passes when 2 distinct confirmed active product Image ads are present", () => {
    const candidates = selectEligibleAuthenticProductCandidates({
      photos: samplePhotos,
      recentSkus: new Set(),
    });
    const skuById = new Map([
      ["p1", "96MP805L"],
      ["p2", "96MP810L"],
      ["p3", "96M918L"],
    ]);

    const compliantPosts = [
      { index: 0, content_type: "Image", content_category: "promotional", featured_product_id: "p1", production_mode: "protected_product" },
      { index: 1, content_type: "Image", content_category: "promotional", featured_product_id: "p2", production_mode: "protected_product" },
      { index: 2, content_type: "Video", content_category: "lifestyle", featured_product_id: null, production_mode: "freeform_generation" },
    ];

    const result = validateRegularAuthenticProductMix({
      regularPosts: compliantPosts,
      eligibleCandidates: candidates,
      confirmedActivePhotoSkuById: skuById,
    });

    expect(result.ok).toBe(true);
    expect(result.actualCount).toBe(2);
    expect(result.missingCount).toBe(0);
  });
});
