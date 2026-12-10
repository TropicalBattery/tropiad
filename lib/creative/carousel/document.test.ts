import { describe, expect, it } from "vitest";

import {
  assertAllSlidesReady,
  buildCarouselDocumentFromBrief,
  buildDefaultCarouselDocument,
  extractSlideHintsFromConcept,
  parseCarouselDocument,
} from "@/lib/creative/carousel/document";

describe("carousel document", () => {
  it("builds a validated multi-slide document with intro/body/cta", () => {
    const doc = buildDefaultCarouselDocument({
      concept: "Stay powered through Jamaican heat",
      slideCount: 5,
    });
    expect(doc.slideCount).toBe(5);
    expect(doc.slides).toHaveLength(5);
    expect(doc.slides[0].role).toBe("intro");
    expect(doc.slides[4].role).toBe("cta");
    expect(doc.slides.slice(1, 4).every((s) => s.role === "body")).toBe(true);
    expect(doc.slides[0].headline).not.toMatch(/__PHASE/);
  });

  it("strips UAT markers from default intro headlines", () => {
    const doc = buildDefaultCarouselDocument({
      concept: "__PHASE24_VAL_UAT__ Festive Christmas gift guide",
      slideCount: 3,
    });
    expect(doc.slides[0].headline).not.toContain("__PHASE24_VAL_UAT__");
    expect(doc.slides[0].headline.toLowerCase()).toContain("festive");
  });

  it("builds gift-guide slides from brief + concept slide cues", () => {
    const concept =
      "__PHASE24_VAL_UAT__ Gift guide. Slide 1 (Intro): 'Nuh Get Lef Behind'. Slide 2: 'Jump Starter'. Slide 3: 'Battery Maintainer'. Slide 4: 'Brake Fluid'. Slide 5 (CTA): 'Find us islandwide.'";
    expect(extractSlideHintsFromConcept(concept)[1]).toMatch(/Jump Starter/i);
    const doc = buildCarouselDocumentFromBrief({
      concept,
      brief: {
        production_mode: "protected_product",
        creative_style: "seasonal",
        layout_id: "seasonal_campaign",
        aspect_ratio: "4:5",
        headline: "Nuh Get Lef' Behind — The Driver's Gift Guide",
        supporting_text: "Practical gifts for drivers.",
        call_to_action: "Shop Islandwide",
        featured_product_sku: "BFCB24X10-OZ-DOT4",
      },
      slideCount: 5,
    });
    expect(doc.slides[0].headline).toMatch(/Nuh Get Lef/i);
    expect(doc.slides[1].headline).toMatch(/Jump Starter/i);
    expect(doc.slides[3].useProductPhoto).toBe(true);
    expect(doc.slides.every((s) => !s.headline.includes("__PHASE"))).toBe(true);
  });

  it("rejects invalid documents", () => {
    expect(parseCarouselDocument({ version: 1, slides: [] })).toBeNull();
  });

  it("requires every slide ready before carousel completion", () => {
    const ok = assertAllSlidesReady(
      [
        { slide_index: 0, status: "ready" },
        { slide_index: 1, status: "ready" },
      ],
      2
    );
    expect(ok).toEqual({ ok: true });

    const incomplete = assertAllSlidesReady(
      [{ slide_index: 0, status: "ready" }],
      2
    );
    expect(incomplete.ok).toBe(false);

    const failed = assertAllSlidesReady(
      [
        { slide_index: 0, status: "ready" },
        { slide_index: 1, status: "failed" },
      ],
      2
    );
    expect(failed.ok).toBe(false);
  });
});
