import { describe, expect, it } from "vitest";

import {
  assertAllSlidesReady,
  buildDefaultCarouselDocument,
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
