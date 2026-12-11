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

function condenseCarouselTakeaway(text: string | null | undefined, maxChars = 110): string {
  const cleaned = stripInternalUatMarkers(text).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  // Prefer the first crisp sentence if it fits cleanly.
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0]?.trim() ?? "";
  if (firstSentence.length >= 24 && firstSentence.length <= maxChars) {
    return firstSentence;
  }
  const cut = cleaned.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function defaultBodySlidesForTopic(
  contextText: string,
  sku: string | null,
  verifiedFacts: string[]
): Array<{ headline: string; supporting: string }> {
  const lower = contextText.toLowerCase();

  if (verifiedFacts.length >= 2) {
    return verifiedFacts.slice(0, 4).map((fact, idx) => ({
      headline:
        fact.length <= 54
          ? fact
          : `Key Point ${idx + 1}: ${fact.slice(0, 40).trim()}…`,
      supporting:
        fact.length > 54
          ? condenseCarouselTakeaway(fact, 105)
          : "Verified guidance from Tropical Battery specialists.",
    }));
  }

  if (/\b(fleet|commercial|truck|van|logistics|depot|downtime|b2b)\b/.test(lower)) {
    return [
      {
        headline: "Schedule proactive voltage checks",
        supporting: "Catch weak commercial batteries before morning dispatch.",
      },
      {
        headline: "Keep terminals clean and tight",
        supporting: "Prevent corrosion-driven no-starts across delivery vans.",
      },
      {
        headline: "Match heavy-duty power to routes",
        supporting: "Keep every commercial vehicle moving with fewer delays.",
      },
    ];
  }

  if (/\b(christmas|grand market|holiday|gift|festive|season)\b/.test(lower)) {
    return [
      {
        headline: "Jump starters for holiday travel",
        supporting: "Compact roadside peace of mind for every family trip.",
      },
      {
        headline: "Smart battery maintainers",
        supporting: "Keep parked vehicles ready between busy holiday drives.",
      },
      {
        headline: sku
          ? "Verified maintenance essentials"
          : "Practical gifts drivers actually use",
        supporting: "Trusted automotive power and accessories across Jamaica.",
      },
    ];
  }

  if (/\b(heat|tropical|short trip|terminal|maintenance|battery|tip|sign|care)\b/.test(lower)) {
    return [
      {
        headline: "Tropical heat accelerates wear",
        supporting: "High under-hood temperatures shorten battery life faster.",
      },
      {
        headline: "Short trips limit full recharge",
        supporting: "Frequent stop-and-go drives drain reserve starting power.",
      },
      {
        headline: "Check terminals & test early",
        supporting: "A quick branch voltage test prevents sudden no-starts.",
      },
    ];
  }

  return [
    {
      headline: "Built for Jamaican roads & heat",
      supporting: "Reliable starting power engineered for tropical climates.",
    },
    {
      headline: "Quick diagnostic checks",
      supporting: "Spot weak charge early before it disrupts your day.",
    },
    {
      headline: "Expert islandwide support",
      supporting: "Trained teams ready to help at every Tropical Battery branch.",
    },
  ];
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
    condenseCarouselTakeaway(brief?.supporting_text, 110) ||
    "Practical power tips for drivers across Jamaica.";
  const cta =
    stripInternalUatMarkers(brief?.call_to_action) ||
    conceptHints[count - 1] ||
    "Visit a Branch";
  const instructions = stripInternalUatMarkers(brief?.composition_instructions);
  const visual = stripInternalUatMarkers(brief?.visual_direction);
  const sku = brief?.featured_product_sku?.trim() || null;
  const verifiedFacts = (brief?.verified_product_facts ?? [])
    .map((f) => stripInternalUatMarkers(f))
    .filter(Boolean);

  const topicContext = [
    params.concept,
    headline,
    supporting,
    visual,
    brief?.marketing_objective ?? "",
  ].join(" ");
  const bodyDefaults = defaultBodySlidesForTopic(topicContext, sku, verifiedFacts);

  const slides: CarouselSlideBrief[] = [];
  for (let i = 0; i < count; i += 1) {
    const role = i === 0 ? "intro" : i === count - 1 ? "cta" : "body";
    const bodyIndex = Math.max(0, i - 1);
    const hinted = conceptHints[i];
    const bodyFallback = bodyDefaults[bodyIndex % bodyDefaults.length]!;
    slides.push({
      index: i,
      role,
      headline: (
        role === "intro"
          ? headline
          : role === "cta"
            ? hinted || cta
            : hinted || bodyFallback.headline
      ).slice(0, 120),
      supportingText:
        role === "intro"
          ? supporting
          : role === "cta"
            ? "Islandwide locations and expert battery advice."
            : hinted
              ? condenseCarouselTakeaway(bodyFallback.supporting, 105)
              : bodyFallback.supporting,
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
