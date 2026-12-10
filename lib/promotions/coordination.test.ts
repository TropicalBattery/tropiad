import { describe, expect, it } from "vitest";

import {
  buildCoordinatedPromotionsPromptSection,
  coordinatePromotionsWithOverstock,
} from "@/lib/promotions/coordination";
import type { Promotion } from "@/lib/supabase/types";

function makePromo(
  overrides: Partial<Promotion> & { id: string; title: string }
): Promotion {
  return {
    id: overrides.id,
    company_id: "comp-1",
    title: overrides.title,
    description: overrides.description ?? null,
    discount_type: overrides.discount_type ?? "percentage",
    discount_value: overrides.discount_value ?? "15% off",
    promo_code: overrides.promo_code ?? null,
    start_date: overrides.start_date ?? "2026-12-01",
    end_date: overrides.end_date ?? "2026-12-31",
    platforms: overrides.platforms ?? ["instagram"],
    status: overrides.status ?? "active",
    scope: overrides.scope ?? "general",
    target_skus: overrides.target_skus ?? [],
    approved_copy: overrides.approved_copy ?? null,
    approved_selling_price: overrides.approved_selling_price ?? null,
    currency: overrides.currency ?? "JMD",
    conditions: overrides.conditions ?? null,
    approval_status: overrides.approval_status ?? "approved",
    created_at: overrides.created_at ?? "2026-12-01T00:00:00.000Z",
  };
}

describe("Promotions Coordination & Conflict Detection", () => {
  it("combines an approved product promotion with a matching overstock SKU into one coordinated offer", () => {
    const promos: Promotion[] = [
      makePromo({
        id: "p-xmas-econo",
        title: "Christmas Battery Special",
        scope: "product",
        target_skus: ["96MP810L"],
        approved_copy: "Get J$1,500 off ECONO 12V Battery this December.",
        approved_selling_price: 23500,
        conditions: "Valid through Dec 31 at participating branches.",
        approval_status: "approved",
      }),
      makePromo({
        id: "p-general-brand",
        title: "Free Islandwide Battery Check",
        scope: "general",
        discount_value: "Complimentary test",
        approval_status: "approved",
      }),
    ];

    const result = coordinatePromotionsWithOverstock({
      promotions: promos,
      overstockSkus: ["96MP810L"],
      referenceDateIso: "2026-12-09",
    });

    expect(result.conflicts).toHaveLength(0);
    expect(result.coordinatedBySku["96MP810L"]).toBeDefined();
    expect(result.coordinatedBySku["96MP810L"].promotion.id).toBe(
      "p-xmas-econo"
    );
    // Must NOT also appear in otherProductPromotions (prevents duplicate ads!)
    expect(result.otherProductPromotions).toHaveLength(0);
    expect(result.generalPromotions).toHaveLength(1);

    const prompt = buildCoordinatedPromotionsPromptSection({
      generalPromotions: result.generalPromotions,
      otherProductPromotions: result.otherProductPromotions,
      coordinatedOverstockPromos: Object.values(result.coordinatedBySku),
    });
    expect(prompt).toContain("NEVER invent discounts");
    expect(prompt).toContain("96MP810L");
    expect(prompt).toContain("ONE unified concept");
  });

  it("flags overlapping promotions on the same SKU and unapproved draft promotions", () => {
    const promos: Promotion[] = [
      makePromo({
        id: "p-1",
        title: "Promo A",
        scope: "product",
        target_skus: ["96M918L"],
        approval_status: "approved",
      }),
      makePromo({
        id: "p-2",
        title: "Promo B",
        scope: "product",
        target_skus: ["96M918L"],
        approval_status: "approved",
      }),
      makePromo({
        id: "p-draft",
        title: "Unapproved Draft Promo",
        scope: "product",
        target_skus: ["96MP810L"],
        approval_status: "draft",
      }),
    ];

    const result = coordinatePromotionsWithOverstock({
      promotions: promos,
      overstockSkus: ["96M918L", "96MP810L"],
      referenceDateIso: "2026-12-09",
    });

    expect(
      result.conflicts.some(
        (c) =>
          c.kind === "overlapping_sku_promotions" && c.sku === "96M918L"
      )
    ).toBe(true);
    expect(
      result.conflicts.some(
        (c) =>
          c.kind === "unapproved_promotion_on_overstock_sku" &&
          c.sku === "96MP810L"
      )
    ).toBe(true);
    // Unapproved draft must NEVER be coordinated into campaigns
    expect(result.coordinatedBySku["96MP810L"]).toBeUndefined();
  });
});
