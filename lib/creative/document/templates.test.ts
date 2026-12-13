import { describe, expect, it } from "vitest";

import { buildCreativeDocumentFromLayout } from "@/lib/creative/document/factory";
import { sanitizeTemplateDocument } from "@/lib/creative/document/templates";
import type { BrandConfig } from "@/lib/supabase/types";

const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";

const BRAND = {
  company_id: COMPANY_ID,
  primary_color: "#E32726",
  secondary_color: "#212222",
  accent_color: "#0047BA",
  logo_url: null,
} as BrandConfig;

describe("template sanitization", () => {
  it("drops prices, promotional claims, and unverified specifications", () => {
    const document = buildCreativeDocumentFromLayout({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      layoutId: "product_spotlight",
      aspectRatio: "1:1",
      productionMode: "protected_product",
      headline: "Save 20% this weekend",
      supportingText: "Visit a branch. Was $12,000.",
      callToAction: "Shop now",
      verifiedProductFacts: ["Unverified CCA 800"],
      product: {
        id: "31fc8074-d9cf-40ef-952e-11ebc4fb29b0",
        sku: "96MA807",
        name: "96MA807",
        url: "https://qunnxsxeevoeflqfrzwz.supabase.co/storage/v1/object/public/brand-assets/tropical-battery/products/battery.png",
      },
      source: "manual",
    });
    const sanitized = sanitizeTemplateDocument({
      ...document,
      postId: "664c89c2-4899-47c1-aeaf-72290ae37386",
    });
    expect(sanitized.copy.headline).toBe("Tropical Battery");
    expect(sanitized.copy.supportingText).toBe("Visit a branch.");
    expect(sanitized.copy.verifiedProductFacts).toEqual([]);
    expect(sanitized.postId).toBeNull();
    expect(sanitized.status).toBe("draft");
  });
});
