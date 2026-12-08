import {
  carouselDocumentSchema,
  type CarouselDocument,
  type CarouselSlideBrief,
} from "@/lib/creative/carousel/types";

/** Build a validated carousel document from a marketing concept. */
export function buildDefaultCarouselDocument(params: {
  concept: string;
  headlineHints?: string[];
  slideCount?: number;
}): CarouselDocument {
  const count = Math.min(10, Math.max(2, params.slideCount ?? 5));
  const base = params.concept.replace(/\s+/g, " ").trim().slice(0, 100);
  const slides: CarouselSlideBrief[] = [];

  for (let i = 0; i < count; i += 1) {
    const role = i === 0 ? "intro" : i === count - 1 ? "cta" : "body";
    const hint = params.headlineHints?.[i];
    slides.push({
      index: i,
      role,
      headline:
        hint ??
        (role === "intro"
          ? base.slice(0, 60) || "Tropical Battery"
          : role === "cta"
            ? "Visit Tropical Battery today"
            : `Point ${i}: stay powered`),
      supportingText:
        role === "cta"
          ? "Island-wide locations. Expert advice."
          : "Built for Jamaican heat, roads, and daily driving.",
      ctaText: role === "cta" ? "Find a branch" : null,
      instructions: null,
      useProductPhoto: role === "body" && i === 1,
      useAiBackground: false,
    });
  }

  return carouselDocumentSchema.parse({
    version: 1,
    aspectRatio: "1:1",
    slideCount: count,
    slides,
    sharedBrandMark: true,
  });
}

export function parseCarouselDocument(raw: unknown): CarouselDocument | null {
  const parsed = carouselDocumentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Extract ordered public slide URLs from a persisted carousel document. */
export function getCarouselSlideUrls(raw: unknown): string[] {
  const doc = parseCarouselDocument(raw);
  if (!doc?.slideUrls?.length) {
    return [];
  }
  return doc.slideUrls.filter((url) => typeof url === "string" && url.length > 0);
}

export function assertAllSlidesReady(
  slides: { slide_index: number; status: string }[],
  expectedCount: number
): { ok: true } | { ok: false; reason: string } {
  if (slides.length < expectedCount) {
    return {
      ok: false,
      reason: `Carousel incomplete: ${slides.length}/${expectedCount} slides persisted.`,
    };
  }
  const failed = slides.filter((s) => s.status === "failed");
  if (failed.length > 0) {
    return {
      ok: false,
      reason: `Carousel has ${failed.length} failed slide(s).`,
    };
  }
  const notReady = slides.filter((s) => s.status !== "ready");
  if (notReady.length > 0) {
    return {
      ok: false,
      reason: `Carousel has ${notReady.length} slide(s) not ready.`,
    };
  }
  return { ok: true };
}
