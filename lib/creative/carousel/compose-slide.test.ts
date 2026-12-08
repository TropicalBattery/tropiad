import { describe, expect, it } from "vitest";

import { composeCarouselSlide } from "@/lib/creative/carousel/compose-slide";

describe("composeCarouselSlide", () => {
  it("renders a branded JPEG buffer for an intro slide", async () => {
    const result = await composeCarouselSlide({
      slide: {
        index: 0,
        role: "intro",
        headline: "Power through the heat",
        supportingText: "Built for Jamaican roads.",
        ctaText: null,
        instructions: null,
        useProductPhoto: false,
        useAiBackground: false,
      },
      brandName: "Tropical Battery",
      primaryColor: "#C8102E",
    });

    expect(result.buffer.length).toBeGreaterThan(1000);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
  }, 20_000);
});
