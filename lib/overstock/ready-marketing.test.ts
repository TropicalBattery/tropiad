import { describe, expect, it } from "vitest";

import { selectReadyForMarketingProducts } from "@/lib/overstock/ready-marketing";
import type { OverstockItem } from "@/lib/queries/overstock";

function item(
  sku: string,
  excessValue: number,
  overrides: Partial<OverstockItem> = {}
): OverstockItem {
  return {
    sku,
    product_name: `${sku} product`,
    quantity_available: 100,
    stock_position: 100,
    months_of_cover: 12,
    excess_units: 40,
    excess_value_local: excessValue,
    ...overrides,
  };
}

describe("selectReadyForMarketingProducts", () => {
  it("returns only ready SKUs and orders them by live opportunity score", () => {
    const ready = selectReadyForMarketingProducts({
      items: [
        item("AC-310", 530657),
        item("96MP805", 5477793),
        item("96MA807", 257981),
        item("AW-075", 2845114),
      ],
      readinessBySku: {
        "AC-310": { state: "ready_for_marketing" },
        "96MP805": { state: "ready_for_marketing" },
        "96MA807": { state: "ready_for_marketing" },
        "AW-075": { state: "active_campaign_exists" },
      },
      scoreBySku: {
        "96MP805": { opportunityScore: 59, rank: 10 },
        "AC-310": { opportunityScore: 54, rank: 19 },
        "96MA807": { opportunityScore: 34, rank: 73 },
        "AW-075": { opportunityScore: 76, rank: 2 },
      },
    });

    expect(ready.map((row) => row.sku)).toEqual([
      "96MP805",
      "AC-310",
      "96MA807",
    ]);
    expect(ready[0]?.opportunityScore).toBe(59);
  });

  it("drops a previously ready SKU when readiness is no longer ready", () => {
    const ready = selectReadyForMarketingProducts({
      items: [item("96MP805", 5477793)],
      readinessBySku: {
        "96MP805": { state: "already_queued" },
      },
    });

    expect(ready).toEqual([]);
  });
});
