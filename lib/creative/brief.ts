import { z } from "zod";

import {
  ASPECT_RATIOS,
  CREATIVE_STYLES,
  LAYOUT_IDS,
  PRODUCTION_MODES,
  type AspectRatio,
  type CreativeStyle,
  type LayoutId,
  type ProductionMode,
} from "@/lib/creative/types";

export const creativeBriefSchema = z
  .object({
    marketing_objective: z.string().trim().min(1).max(500).optional(),
    target_audience: z.string().trim().min(1).max(500).optional(),
    content_category: z
      .enum(["educational", "promotional", "engagement"])
      .optional(),
    creative_style: z.enum(CREATIVE_STYLES).optional(),
    production_mode: z.enum(PRODUCTION_MODES).optional(),
    layout_id: z.enum(LAYOUT_IDS).optional(),
    featured_product_sku: z.string().trim().min(1).max(120).nullable().optional(),
    product_photo_reference: z.string().trim().min(1).max(500).nullable().optional(),
    visual_direction: z.string().trim().min(1).max(1000).optional(),
    background_description: z.string().trim().min(1).max(500).optional(),
    /**
     * Explicit background source for protected product ads.
     * Only `ai_empty_plate` may trigger external AI background generation.
     * Presence of background_description alone must not invoke AI.
     */
    background_source: z.enum(["programmatic", "ai_empty_plate"]).optional(),
    composition_instructions: z.string().trim().min(1).max(1000).optional(),
    headline: z.string().trim().min(1).max(120).optional(),
    supporting_text: z.string().trim().min(1).max(240).nullable().optional(),
    call_to_action: z.string().trim().min(1).max(80).nullable().optional(),
    aspect_ratio: z.enum(ASPECT_RATIOS).optional(),
    product_preservation_requirements: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .optional(),
    verified_product_facts: z.array(z.string().trim().min(1).max(240)).max(12).optional(),
    brand_application_requirements: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export type CreativeBrief = z.infer<typeof creativeBriefSchema>;

/** Claims Claude must not invent in briefs or concepts. */
export const FORBIDDEN_CLAIM_RULES = [
  "Do not invent product specifications, prices, warranties, discounts, certifications, free services, or performance comparisons.",
  "Do not invent universal driving speed/duration requirements, product superiority claims, or unsupported statistics.",
  "Product-related creative briefs may only use verified inventory / company information supplied in context.",
  "If a fact is unknown, omit it rather than guessing. Flag uncertain claims for human verification in risk notes when available.",
  "Avoid overly negative or alarmist language across multiple consecutive advertisements.",
].join(" ");

/** Artwork vs caption copy contract for creative_brief fields. */
export const ARTWORK_COPY_RULES = [
  "Artwork headline: generally 4–8 words; strong, punchy, and scannable.",
  "Artwork supporting_text: optional and concise (1 short sentence, <= 110 characters). Detailed explanation belongs in the social caption, never as a presentation slide paragraph.",
  "Artwork call_to_action: optional; normally 2–5 words. Prefer null when a photography-led logo+headline layout is stronger.",
  "Do not put long educational explanations, bullet tutorials, or multi-sentence pitches into artwork fields.",
  "Educational graphics and carousels should pair short visual headlines with concise takeaways and meaningful visual illustrations/icons rather than walls of text.",
].join(" ");

export function parseCreativeBrief(input: unknown): CreativeBrief | null {
  if (input == null) {
    return null;
  }
  const parsed = creativeBriefSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function defaultAspectRatio(brief?: CreativeBrief | null): AspectRatio {
  return brief?.aspect_ratio ?? "1:1";
}

export function defaultCreativeStyle(
  brief?: CreativeBrief | null,
  contentCategory?: string | null
): CreativeStyle {
  if (brief?.creative_style) {
    return brief.creative_style;
  }
  switch (contentCategory) {
    case "educational":
      return "educational";
    case "promotional":
      return "retail_promotion";
    default:
      return "lifestyle";
  }
}

export function layoutForStyle(style: CreativeStyle): LayoutId {
  switch (style) {
    case "premium_studio":
    case "minimalist":
      return "product_spotlight";
    case "retail_promotion":
      return "retail_promotion";
    case "educational":
      return "educational_graphic";
    case "technical_highlight":
      return "technical_highlight";
    case "lifestyle":
    case "customer_awareness":
    case "product_range":
      return "lifestyle_awareness";
    case "seasonal":
      return "seasonal_campaign";
    default:
      return "product_spotlight";
  }
}

export function preferredProductionMode(
  brief: CreativeBrief | null | undefined,
  hasEligibleProductPhoto: boolean
): ProductionMode {
  void hasEligibleProductPhoto;
  // Claude's production_mode is authoritative when present.
  if (brief?.production_mode) {
    return brief.production_mode;
  }
  // Only treat an explicit featured SKU as a protected-product cue when the
  // style itself is a packaging / retail SKU promotion — not lifestyle,
  // educational, seasonal, or brand-awareness scenes.
  const style = brief?.creative_style ?? null;
  const hasSku = Boolean(brief?.featured_product_sku?.trim());
  if (
    hasSku &&
    (style === "premium_studio" ||
      style === "retail_promotion" ||
      style === "product_range" ||
      style === "technical_highlight" ||
      style === "minimalist")
  ) {
    return "protected_product";
  }
  if (
    style === "educational" ||
    style === "retail_promotion" ||
    style === "seasonal"
  ) {
    return "template_based";
  }
  // Do not force protected composition merely because a product photo exists.
  // Lifestyle / brand / engagement remain freeform-eligible without a photo.
  return "freeform_generation";
}

/** True when the brief explicitly requires authentic packaging photography. */
export function requiresAuthenticProductPhoto(
  brief: CreativeBrief | null | undefined
): boolean {
  if (!brief) return false;
  if (brief.production_mode === "protected_product") return true;
  if (brief.production_mode === "premium_reference") return true;
  if (
    brief.production_mode === "freeform_generation" ||
    brief.production_mode === "template_based"
  ) {
    return false;
  }
  const style = brief.creative_style ?? null;
  return Boolean(
    brief.featured_product_sku?.trim() &&
      (style === "premium_studio" ||
        style === "retail_promotion" ||
        style === "product_range" ||
        style === "technical_highlight" ||
        style === "minimalist")
  );
}

export function briefFromConceptFallback(params: {
  concept: string;
  contentCategory?: string | null;
  featuredSku?: string | null;
}): CreativeBrief {
  const headline = deriveHeadline(params.concept);
  const style = defaultCreativeStyle(null, params.contentCategory);
  return {
    marketing_objective: "Brand-consistent social advertisement",
    content_category:
      params.contentCategory === "educational" ||
      params.contentCategory === "promotional" ||
      params.contentCategory === "engagement"
        ? params.contentCategory
        : undefined,
    creative_style: style,
    production_mode: params.featuredSku
      ? "protected_product"
      : preferredProductionMode(null, false),
    layout_id: layoutForStyle(style),
    featured_product_sku: params.featuredSku ?? null,
    visual_direction: params.concept.slice(0, 500),
    headline,
    supporting_text: null,
    call_to_action: "Visit Tropical Battery",
    aspect_ratio: "1:1",
    product_preservation_requirements:
      "Do not alter product labels, terminals, dimensions, packaging, colours, or specifications.",
    verified_product_facts: [],
    brand_application_requirements:
      "Use official logo and brand colours; render text programmatically.",
  };
}

function deriveHeadline(concept: string): string {
  const cleaned = concept
    .replace(/__PHASE\d+[A-Z0-9_]*__/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // If the concept explicitly quotes a title (e.g. "titled '...'"), prefer it when concise.
  const quotedTitle = cleaned.match(
    /(?:titled|headline|called)\s+['"“]([^'"”]{6,60})['"”]/i
  );
  if (quotedTitle?.[1]) {
    const candidate = quotedTitle[1].replace(/[…]+$/g, "").replace(/\.{3,}$/g, "").trim();
    if (candidate.length >= 6 && candidate.length <= 60) {
      return candidate;
    }
  }

  const firstSentence = cleaned
    .split(/[.!?\n]/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!firstSentence) {
    return "Built for the Road Ahead";
  }

  // Concept fields are often editorial meta-descriptions ("A forward-looking New Year
  // brand storytelling post celebrating..."). Never dump a meta-description or append
  // ellipses (`…`) onto artwork — derive a crisp, customer-facing headline instead.
  const isMetaDescription =
    /^(?:a|an|this)\s+(?:[\w-]+\s*,?\s*){0,5}(?:post|image|video|carousel|reel|story|ad|advertisement|campaign|graphic|visual|concept)\b/i.test(
      firstSentence
    );
  if (isMetaDescription || firstSentence.length > 56) {
    const lower = cleaned.toLowerCase();
    if (/\b(new year|2025|2026|2027|fresh start|journey forward)\b/.test(lower)) {
      return "Drive Into the New Year Strong";
    }
    if (/\b(fleet|commercial|logistics|delivery|downtime|b2b)\b/.test(lower)) {
      return "Keep Your Fleet Moving Strong";
    }
    if (/\b(christmas|grand market|holiday|festive|boxing day)\b/.test(lower)) {
      return "Power Every Holiday Mile";
    }
    if (/\b(hybrid|ev|electric)\b/.test(lower)) {
      return "Powering Jamaica's Hybrid Roads";
    }
    if (/\b(suv|pickup|truck|heavy)\b/.test(lower)) {
      return "Built for Heavy-Duty Island Drives";
    }
    if (/\b(heat|tropical|climate|salt|coastal|rain|storm)\b/.test(lower)) {
      return "Engineered for Jamaican Conditions";
    }
    if (/\b(jump\s*starter|portable|emergency)\b/.test(lower)) {
      return "Be Ready Wherever the Road Leads";
    }
    if (isMetaDescription) {
      return "Built for the Road Ahead";
    }
    // Trim cleanly on a word boundary without ever appending ellipses.
    const words = firstSentence.split(/\s+/);
    const out: string[] = [];
    for (const w of words) {
      const next = out.length > 0 ? `${out.join(" ")} ${w}` : w;
      if (next.length > 52) break;
      out.push(w);
    }
    return out.join(" ").replace(/[,;:\-–—]+$/, "").trim() || "Built for the Road Ahead";
  }

  return firstSentence.replace(/[…]+$/g, "").replace(/\.{3,}$/g, "").trim();
}

/**
 * Ensure photographic image-generation prompts accurately reflect the approved
 * marketing concept's subject and environment (e.g. commercial fleet vehicles
 * and depots for fleet management ads rather than unrelated passenger cars).
 * Deterministic and zero-cost — preserves the base prompt while appending
 * explicit subject/environment guardrails only when missing.
 */
export function alignPhotographicPromptWithConcept(params: {
  prompt: string;
  concept: string;
  brief?: CreativeBrief | null;
}): string {
  const basePrompt = params.prompt.trim();
  const contextText = [
    params.concept,
    params.brief?.marketing_objective ?? "",
    params.brief?.target_audience ?? "",
    params.brief?.headline ?? "",
    params.brief?.visual_direction ?? "",
    params.brief?.background_description ?? "",
  ]
    .join(" ")
    .toLowerCase();

  const lowerPrompt = basePrompt.toLowerCase();
  const additions: string[] = [];

  const isFleetCommercial =
    /\b(fleet|commercial vehicle|commercial fleet|delivery van|box truck|logistics|dispatch|depot|b2b fleet|fleet manager|fleet management|service truck|company vehicles|downtime)\b/.test(
      contextText
    );
  const isMarine = /\b(marine|boat|yacht|fishing vessel|marina|harbor|harbour)\b/.test(
    contextText
  );
  const isSolarBackup =
    /\b(solar|inverter|backup power|home power|power outage|off-grid|photovoltaic)\b/.test(
      contextText
    );
  const isMotorcycle = /\b(motorcycle|motorbike|scooter|two-wheeler)\b/.test(
    contextText
  );

  if (isFleetCommercial) {
    const mentionsCommercialSubject =
      /\b(delivery van|box truck|commercial van|commercial truck|service truck|fleet yard|fleet depot|logistics depot|commercial vehicles)\b/.test(
        lowerPrompt
      );
    if (!mentionsCommercialSubject) {
      additions.push(
        "Concept-aligned subject: modern commercial fleet vehicles (white commercial delivery vans, box trucks, and utility pickups) organized in a clean Caribbean commercial fleet depot yard during morning dispatch, avoiding unrelated private passenger sedans."
      );
    } else if (!/avoid.*passenger|no.*sedan/i.test(lowerPrompt)) {
      additions.push(
        "Keep focus strictly on commercial fleet vehicles and depot operations, not unrelated private passenger cars."
      );
    }
  } else if (isMarine && !/\b(boat|marine|marina|yacht|harbor|harbour)\b/.test(lowerPrompt)) {
    additions.push(
      "Concept-aligned subject: authentic Caribbean coastal marina and marine vessel setting rather than an inland roadway."
    );
  } else if (
    isSolarBackup &&
    !/\b(solar|panel|inverter|rooftop|home|house)\b/.test(lowerPrompt)
  ) {
    additions.push(
      "Concept-aligned subject: clean Caribbean residential or commercial solar panels and reliable home backup power environment."
    );
  } else if (
    isMotorcycle &&
    !/\b(motorcycle|motorbike|scooter)\b/.test(lowerPrompt)
  ) {
    additions.push(
      "Concept-aligned subject: authentic motorcycle/scooter commuter scene rather than a four-door car."
    );
  }

  if (additions.length === 0) {
    return basePrompt;
  }
  return `${basePrompt} ${additions.join(" ")}`.trim();
}

export function creativeBriefPromptContract(): string {
  return [
    "Optional structured field `creative_brief` may be included on each concept object.",
    "When present, creative_brief must be a JSON object with any of:",
    "marketing_objective, target_audience, content_category, creative_style, production_mode,",
    "layout_id, featured_product_sku, product_photo_reference, visual_direction, background_description,",
    "composition_instructions, headline, supporting_text, call_to_action, aspect_ratio,",
    "product_preservation_requirements, verified_product_facts (array of strings), brand_application_requirements.",
    `creative_style one of: ${CREATIVE_STYLES.join(", ")}.`,
    `production_mode one of: ${PRODUCTION_MODES.join(", ")}.`,
    `layout_id one of: ${LAYOUT_IDS.join(", ")}.`,
    `aspect_ratio one of: ${ASPECT_RATIOS.join(", ")}.`,
    "The human-readable `concept` string remains REQUIRED for Gate 1 approval.",
    "Keep each creative_brief field concise (1-2 short sentences max); omit optional fields that do not apply rather than padding with filler.",
    FORBIDDEN_CLAIM_RULES,
    "Prefer diverse creative_style values across the weekly batch. Avoid repeating workshop/technician scenes for every product.",
    "Choose production_mode from the marketing objective — do not force a fixed product-to-general-content ratio.",
    "Use protected_product only when the concept explicitly promotes a specific inventory product, SKU, or overstock item and packaging authenticity matters.",
    "Lifestyle, brand awareness, educational, seasonal, and engagement concepts may use freeform_generation (or template_based) without a product photograph.",
    "Photographic visual_direction and background_description MUST accurately match the exact subject, vehicle class, and setting of the marketing concept (for example, commercial delivery vans, trucks, and a fleet depot for fleet management ads — never an unrelated passenger car).",
    "Do not request premium_reference unless explicitly required.",
    ARTWORK_COPY_RULES,
  ].join("\n");
}
