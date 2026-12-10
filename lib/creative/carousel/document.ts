import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import {
  carouselDocumentSchema,
  type CarouselDocument,
  type CarouselSlideBrief,
} from "@/lib/creative/carousel/types";
import type { CreativeBrief } from "@/lib/creative/brief";

/** Build a validated carousel document from a marketing concept. */
export function buildDefaultCarouselDocument(params: {
  concept: string;
  headlineHints?: string[];
  slideCount?: number;
}): CarouselDocument {
  const count = Math.min(10, Math.max(2, params.slideCount ?? 5));
  const base =
    stripInternalUatMarkers(params.concept).replace(/\s+/g, " ").trim().slice(0, 100) ||
    "Tropical Battery";
  const slides: CarouselSlideBrief[] = [];

  for (let i = 0; i < count; i += 1) {
    const role = i === 0 ? "intro" : i === count - 1 ? "cta" : "body";
    const hint = params.headlineHints?.[i]
      ? stripInternalUatMarkers(params.headlineHints[i])
      : null;
    slides.push({
      index: i,
      role,
      headline:
        hint ||
        (role === "intro"
          ? base.slice(0, 60) || "Tropical Battery"
          : role === "cta"
            ? "Visit Tropical Battery today"
            : `Keep your vehicle ready`),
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

/** Extract slide headlines from concept text like `Slide 2: 'Jump Starter' — ...`. */
export function extractSlideHintsFromConcept(concept: string): string[] {
  const cleaned = stripInternalUatMarkers(concept);
  const hints: string[] = [];
  const re =
    /Slide\s+(\d+)\s*(?:\([^)]+\))?\s*:\s*(?:['"]([^'"]+)['"]|([^.\n]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    const index = Number(match[1]) - 1;
    const headline = (match[2] || match[3] || "")
      .replace(/\s*[—–-]\s*.*$/, "")
      .trim();
    if (!Number.isFinite(index) || index < 0 || !headline) continue;
    hints[index] = headline.slice(0, 120);
  }
  return hints;
}

/**
 * Prefer structured creative-brief slide direction over generic concept fallbacks.
 * Does not invent product identities — only uses brief/concept copy and composition notes.
 */
export function buildCarouselDocumentFromBrief(params: {
  concept: string;
  brief: CreativeBrief | null | undefined;
  slideCount?: number;
}): CarouselDocument {
  const brief = params.brief;
  const conceptHints = extractSlideHintsFromConcept(params.concept);
  if (!brief && conceptHints.filter(Boolean).length < 2) {
    return buildDefaultCarouselDocument({
      concept: params.concept,
      slideCount: params.slideCount,
      headlineHints: conceptHints,
    });
  }

  const count = Math.min(
    10,
    Math.max(2, params.slideCount ?? Math.max(5, conceptHints.filter(Boolean).length || 5))
  );
  const headline =
    stripInternalUatMarkers(brief?.headline) ||
    conceptHints[0] ||
    stripInternalUatMarkers(params.concept).slice(0, 72) ||
    "Tropical Battery";
  const supporting =
    stripInternalUatMarkers(brief?.supporting_text) ||
    "Practical products for the drivers who keep Jamaica moving.";
  const cta =
    stripInternalUatMarkers(brief?.call_to_action) ||
    conceptHints[count - 1] ||
    "Shop Islandwide";
  const instructions = stripInternalUatMarkers(brief?.composition_instructions);
  const visual = stripInternalUatMarkers(brief?.visual_direction);
  const sku = brief?.featured_product_sku?.trim() || null;

  const bodyDefaults = [
    "Jump starter — peace of mind on any road",
    "Battery maintainer — for cars that sit between trips",
    sku
      ? "DOT4 brake fluid — the practical, know-what-they-need gift"
      : "Maintenance essentials for serious drivers",
  ];

  const slides: CarouselSlideBrief[] = [];
  for (let i = 0; i < count; i += 1) {
    const role = i === 0 ? "intro" : i === count - 1 ? "cta" : "body";
    const bodyIndex = Math.max(0, i - 1);
    const hinted = conceptHints[i];
    slides.push({
      index: i,
      role,
      headline: (
        role === "intro"
          ? headline
          : role === "cta"
            ? hinted || cta
            : hinted || bodyDefaults[bodyIndex % bodyDefaults.length]!
      ).slice(0, 120),
      supportingText:
        role === "intro"
          ? supporting.slice(0, 280)
          : role === "cta"
            ? "Tropical Battery — islandwide locations and expert advice."
            : supporting.slice(0, 280),
      ctaText: role === "cta" ? cta.slice(0, 48) : null,
      instructions:
        [visual, instructions].filter(Boolean).join(" ").slice(0, 800) || null,
      // Authenticated product photo only on the dedicated product slide when available.
      useProductPhoto: Boolean(sku) && role === "body" && bodyIndex === 2,
      useAiBackground: false,
    });
  }

  const aspect =
    brief?.aspect_ratio === "4:5" ||
    brief?.aspect_ratio === "9:16" ||
    brief?.aspect_ratio === "1:1"
      ? brief.aspect_ratio
      : "1:1";

  return carouselDocumentSchema.parse({
    version: 1,
    aspectRatio: aspect === "9:16" ? "1:1" : aspect,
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
