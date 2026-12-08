import { describe, expect, it } from "vitest";

import { normalizeLiveUatCreativeBrief } from "@/lib/live-uat/brief-normalize";

describe("normalizeLiveUatCreativeBrief", () => {
  it("maps invalid spotlight enums to protected_product with programmatic background", () => {
    const brief = normalizeLiveUatCreativeBrief({
      production_mode: "protected_product_spotlight",
      creative_style: "Bold product hero shot with high-contrast background",
      layout_id: "hero-product-center-v1",
      aspect_ratio: "1:1",
      featured_product_sku: "ECON-BATT-001",
      headline: "Power That Won't Let You Down",
      supporting_text: "Built for Jamaican roads.",
      call_to_action: "Shop today",
      background_description: "Deep charcoal gradient background",
    });
    expect(brief?.production_mode).toBe("protected_product");
    expect(brief?.creative_style).toBe("premium_studio");
    expect(brief?.layout_id).toBe("product_spotlight");
    expect(brief?.headline).toContain("Power");
    expect(brief?.background_source).toBe("programmatic");
  });

  it("marks empty-background composite as ai_empty_plate", () => {
    const brief = normalizeLiveUatCreativeBrief({
      production_mode: "empty_background_plate_composite",
      creative_style: "seasonal",
      layout_id: "seasonal_campaign",
      aspect_ratio: "16:9",
      headline: "Rainy Season Ready",
      background_description:
        "An empty, clean, seamless light grey studio surface — no products, no logos, no text, no people",
    });
    expect(brief?.production_mode).toBe("protected_product");
    expect(brief?.background_source).toBe("ai_empty_plate");
  });

  it("keeps freeform_generation and lifestyle copy", () => {
    const brief = normalizeLiveUatCreativeBrief({
      production_mode: "freeform_generation",
      creative_style: "Cinematic lifestyle photography feel",
      layout_id: "lifestyle-brand-awareness-v1",
      aspect_ratio: "9:16",
      headline: "Every Road. Every Season.",
      supporting_text: "Powered for Jamaican journeys.",
      call_to_action: "Tag a driver",
    });
    expect(brief?.production_mode).toBe("freeform_generation");
    expect(brief?.creative_style).toBe("lifestyle");
    expect(brief?.layout_id).toBe("lifestyle_awareness");
    expect(brief?.headline).toBe("Every Road. Every Season.");
  });
});
