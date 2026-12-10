import { describe, expect, it } from "vitest";

import {
  isPhase3ControlledUatAllowlistedSku,
  PHASE3_CONTROLLED_UAT_PRODUCT_SKUS,
} from "@/lib/phase3-uat/product-allowlist";

describe("phase3 controlled UAT product allowlist", () => {
  it("includes the two confirmed UAT SKUs", () => {
    expect(PHASE3_CONTROLLED_UAT_PRODUCT_SKUS).toEqual([
      "96MP805L",
      "BFCB24X10-OZ-DOT4",
    ]);
    expect(isPhase3ControlledUatAllowlistedSku("96MP805L")).toBe(true);
    expect(isPhase3ControlledUatAllowlistedSku("bfcb24x10-oz-dot4")).toBe(true);
  });

  it("rejects unrelated SKUs", () => {
    expect(isPhase3ControlledUatAllowlistedSku("OTHER-SKU")).toBe(false);
    expect(isPhase3ControlledUatAllowlistedSku(null)).toBe(false);
  });
});
