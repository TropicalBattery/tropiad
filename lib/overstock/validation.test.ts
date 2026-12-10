import { describe, expect, it } from "vitest";

import { deriveContentUxStatus } from "@/lib/content/status";
import {
  evaluateInventoryAndOfferValidation,
  type InventoryValidationSnapshot,
  type ValidationCheckpoint,
} from "@/lib/overstock/validation";
import type { Post, Promotion } from "@/lib/supabase/types";

const freshSync = "2026-12-09T05:00:00.000Z";
const now = new Date("2026-12-09T12:00:00.000Z");

const healthyInventory: InventoryValidationSnapshot = {
  sku: "96MP810L",
  productName: "ECONO 12V Battery",
  isActive: true,
  isDiscontinued: false,
  quantityAvailable: 531,
  stockPosition: 531,
  monthsOfCover: 7.3,
  overstockEligible: true,
  sellingPrice: 24500,
  landedCostLocal: 14200,
  lastSyncAt: freshSync,
};

const basePromo: Promotion = {
  id: "promo-1",
  company_id: "comp-1",
  title: "Holiday Battery Offer",
  description: "Special battery offer",
  discount_type: "fixed",
  discount_value: "J$1,500 off",
  promo_code: null,
  start_date: "2026-12-01",
  end_date: "2026-12-31",
  platforms: ["instagram"],
  status: "active",
  scope: "product",
  target_skus: ["96MP810L"],
  approved_copy: "Save J$1,500 on ECONO 12V Battery through December 31.",
  approved_selling_price: 24500,
  currency: "JMD",
  conditions: "While stocks last at participating branches.",
  approval_status: "approved",
  created_at: "2026-12-01T00:00:00.000Z",
};

describe("Inventory & Pricing Validation Across All 7 Checkpoints", () => {
  const checkpoints: ValidationCheckpoint[] = [
    "overstock_queueing",
    "campaign_ideation",
    "gate1_approval",
    "creative_production",
    "gate2_approval",
    "publication_authorization",
    "pre_publish",
  ];

  it("passes cleanly when stock, freshness, promotion, and selling price are all valid", () => {
    for (const checkpoint of checkpoints) {
      const res = evaluateInventoryAndOfferValidation({
        checkpoint,
        sku: "96MP810L",
        isOverstockPost: true,
        inventory: healthyInventory,
        promotion: basePromo,
        advertisedPrice: 24500,
        referenceDateIso: "2026-12-09",
        now,
      });
      expect(res.status).toBe("valid");
      expect(res.blocked).toBe(false);
    }
  });

  it("fails closed when inventory data cannot be retrieved or is stale", () => {
    const unavailableData = evaluateInventoryAndOfferValidation({
      checkpoint: "pre_publish",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: null,
      inventoryLookupError: "ERP connection timeout",
      now,
    });
    expect(unavailableData.blocked).toBe(true);
    expect(unavailableData.status).toBe("held");
    expect(
      unavailableData.issues.some((i) => i.code === "inventory_lookup_failed")
    ).toBe(true);

    const staleData = evaluateInventoryAndOfferValidation({
      checkpoint: "pre_publish",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: {
        ...healthyInventory,
        lastSyncAt: "2026-12-06T00:00:00.000Z", // >36h stale
      },
      now,
    });
    expect(staleData.blocked).toBe(true);
    expect(
      staleData.issues.some((i) => i.code === "inventory_data_stale")
    ).toBe(true);
  });

  it("distinguishes sold-out / incoming-only products (HOLD) from products no longer qualifying as overstock (WARNING)", () => {
    const soldOut = evaluateInventoryAndOfferValidation({
      checkpoint: "publication_authorization",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: {
        ...healthyInventory,
        quantityAvailable: 0,
        stockPosition: 100, // incoming only — cannot advertise as immediately available
        monthsOfCover: 1.5,
        overstockEligible: false,
      },
      now,
    });
    expect(soldOut.blocked).toBe(true);
    expect(soldOut.status).toBe("held");
    expect(
      soldOut.issues.some(
        (i) =>
          i.code === "incoming_stock_only_no_preorder" ||
          i.code === "inventory_unavailable"
      )
    ).toBe(true);

    const noLongerOverstock = evaluateInventoryAndOfferValidation({
      checkpoint: "gate2_approval",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: {
        ...healthyInventory,
        quantityAvailable: 45, // still in stock!
        stockPosition: 45,
        monthsOfCover: 2.1, // no longer overstock
        overstockEligible: false,
      },
      now,
    });
    expect(noLongerOverstock.blocked).toBe(false);
    expect(noLongerOverstock.status).toBe("warning");
    expect(
      noLongerOverstock.issues.some((i) => i.code === "no_longer_overstock")
    ).toBe(true);
  });

  it("blocks landed cost from ever being used as an advertised selling price and blocks expired promotions", () => {
    const landedCostGuard = evaluateInventoryAndOfferValidation({
      checkpoint: "creative_production",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: healthyInventory,
      advertisedPrice: 14200, // equals landed cost!
      now,
    });
    expect(landedCostGuard.blocked).toBe(true);
    expect(
      landedCostGuard.issues.some(
        (i) => i.code === "advertised_price_matches_landed_cost"
      )
    ).toBe(true);

    const expiredPromo = evaluateInventoryAndOfferValidation({
      checkpoint: "pre_publish",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: healthyInventory,
      promotion: { ...basePromo, end_date: "2026-12-01", status: "expired" },
      referenceDateIso: "2026-12-09",
      now,
    });
    expect(expiredPromo.blocked).toBe(true);
    expect(
      expiredPromo.issues.some((i) => i.code === "promotion_expired")
    ).toBe(true);
  });

  it("surfaces held validation state in Content Workspace status derivation without breaking regular posts", () => {
    const basePost = {
      id: "p1",
      company_id: "c1",
      run_id: "r1",
      platform: "instagram",
      content_type: "image",
      content_category: "promotional",
      concept: "ECONO 12V Battery spotlight",
      caption: "Reliable starts every morning.",
      hashtags: [],
      visual_prompt: null,
      media_url: "https://example.com/econo.png",
      media_type: "image",
      featured_product_id: null,
      voice_over_script: null,
      suggested_time_tag: null,
      gate1_status: "approved",
      gate1_feedback: null,
      gate1_reviewed_at: null,
      gate2_status: "pending",
      gate2_feedback: null,
      gate2_reviewed_at: null,
      pipeline_stage: "ready",
      scheduled_at: null,
      published_at: null,
      zernio_post_id: null,
      video_operation_id: null,
      created_at: "2026-12-09T00:00:00.000Z",
      updated_at: "2026-12-09T00:00:00.000Z",
    } as unknown as Post;

    // Regular post unaffected
    expect(deriveContentUxStatus(basePost).status).toBe("ready_for_review");

    // Held post surfaces clearly with operator hold reason
    const heldPost: Post = {
      ...basePost,
      offer_validation_status: "held",
      offer_validation_reason: "SKU 96MP810L has 0 local stock available.",
    };
    const statusView = deriveContentUxStatus(heldPost);
    expect(statusView.status).toBe("needs_attention");
    expect(statusView.label).toBe("On hold");
    expect(statusView.description).toContain("96MP810L");
  });

  it("fails closed across ALL checkpoints when authoritative inventory, SKU, selling price, or migration approval_status are unavailable", () => {
    // Missing inventory at early checkpoint (overstock_queueing) still blocks
    const earlyMissingInv = evaluateInventoryAndOfferValidation({
      checkpoint: "overstock_queueing",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: null,
      inventoryLookupError: "ERP unavailable",
      now,
    });
    expect(earlyMissingInv.blocked).toBe(true);
    expect(earlyMissingInv.status).toBe("held");

    // Overstock post missing authoritative SKU (pre-migration field unavailable)
    const missingSku = evaluateInventoryAndOfferValidation({
      checkpoint: "gate1_approval",
      sku: null,
      isOverstockPost: true,
      inventory: null,
      now,
    });
    expect(missingSku.blocked).toBe(true);
    expect(missingSku.issues.some((i) => i.code === "inventory_lookup_failed")).toBe(true);

    // Linked promotion missing / inaccessible
    const missingPromo = evaluateInventoryAndOfferValidation({
      checkpoint: "gate2_approval",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: healthyInventory,
      promotion: null,
      promotionIdExpected: "promo-missing-uuid",
      promotionLookupError: "Promotion row missing",
      now,
    });
    expect(missingPromo.blocked).toBe(true);
    expect(missingPromo.issues.some((i) => i.code === "promotion_not_approved")).toBe(true);

    // Pre-migration promotion missing approval_status at strict publish checkpoint
    const legacyPromoWithoutApprovalField: Promotion = {
      ...basePromo,
      approval_status: undefined,
    };
    const unverifiedApproval = evaluateInventoryAndOfferValidation({
      checkpoint: "publication_authorization",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: healthyInventory,
      promotion: legacyPromoWithoutApprovalField,
      referenceDateIso: "2026-12-09",
      now,
    });
    expect(unverifiedApproval.blocked).toBe(true);
    expect(unverifiedApproval.issues.some((i) => i.code === "promotion_not_approved")).toBe(true);

    // Advertised price when live ERP selling_price & retail_price are NULL and no approved promo price exists
    const unverifiedPrice = evaluateInventoryAndOfferValidation({
      checkpoint: "gate1_approval",
      sku: "96MP810L",
      isOverstockPost: true,
      inventory: { ...healthyInventory, sellingPrice: null },
      promotion: null,
      advertisedPrice: 12500,
      now,
    });
    expect(unverifiedPrice.blocked).toBe(true);
    expect(unverifiedPrice.issues.some((i) => i.code === "advertised_price_invalid")).toBe(true);
  });
});
