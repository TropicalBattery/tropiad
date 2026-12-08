import type { CreativeBrief } from "@/lib/creative/brief";
import type { ProductionMode } from "@/lib/creative/types";
import { LIVE_UAT_PRODUCT_REFS } from "@/lib/live-uat/constants";

export type LiveUatScenario = "A" | "B" | "C" | "D" | "E" | null;

/**
 * Infer Live UAT scenario from concept text so production cannot silently
 * freeform exact-SKU / protected product intents when briefs are missing.
 */
export function detectLiveUatScenario(concept: string | null | undefined): LiveUatScenario {
  const text = (concept ?? "").toLowerCase();
  if (!text.includes("__phase23_live_uat__") && !text.includes("phase23")) {
    // Still allow detection when marker stripped for matching titles.
  }
  if (text.includes("empty-background") || text.includes("empty background") || text.includes("composite")) {
    return "E";
  }
  if (text.includes("dot4") || text.includes("brake fluid")) {
    return "B";
  }
  if (text.includes("educational") || text.includes("infographic") || text.includes("5 signs")) {
    return "C";
  }
  if (text.includes("freeform") || text.includes("lifestyle") || text.includes("brand-awareness")) {
    return "D";
  }
  if (
    text.includes("spotlight") ||
    text.includes("economy line") ||
    text.includes("packaging")
  ) {
    return "A";
  }
  return null;
}

export function liveUatScenarioRequirements(scenario: LiveUatScenario): {
  productionMode: ProductionMode;
  backgroundSource?: "programmatic" | "ai_empty_plate";
  featuredProductId: string | null;
  requiresAuthenticPhoto: boolean;
} | null {
  switch (scenario) {
    case "A":
      return {
        productionMode: "protected_product",
        backgroundSource: "programmatic",
        featuredProductId: LIVE_UAT_PRODUCT_REFS.battery.id,
        requiresAuthenticPhoto: true,
      };
    case "B":
      return {
        productionMode: "protected_product",
        backgroundSource: "programmatic",
        featuredProductId: LIVE_UAT_PRODUCT_REFS.fluid.id,
        requiresAuthenticPhoto: true,
      };
    case "C":
      return {
        productionMode: "template_based",
        featuredProductId: null,
        requiresAuthenticPhoto: false,
      };
    case "D":
      return {
        productionMode: "freeform_generation",
        featuredProductId: null,
        requiresAuthenticPhoto: false,
      };
    case "E":
      return {
        productionMode: "protected_product",
        backgroundSource: "ai_empty_plate",
        featuredProductId: LIVE_UAT_PRODUCT_REFS.battery.id,
        requiresAuthenticPhoto: true,
      };
    default:
      return null;
  }
}

/** Prefer the customer-facing phrase after an em dash in the concept title. */
export function extractConceptHeadline(concept: string): string | null {
  const cleaned = concept.replace(/__PHASE23_LIVE_UAT__/gi, "").trim();
  const parts = cleaned.split(/\s+[—–]\s+/);
  if (parts.length < 2) return null;
  const tail = parts[parts.length - 1].trim();
  if (tail.length < 12 || tail.length > 120) return null;
  // Reject terse labels that are not campaign headlines.
  if (/^(seasonal readiness|practical power|authenticity)/i.test(tail)) {
    return null;
  }
  return tail.endsWith(".") ? tail : `${tail}.`;
}

/** Merge scenario enforcement onto a brief for Live UAT posts. */
export function enforceLiveUatScenarioBrief(
  concept: string,
  brief: CreativeBrief | null
): CreativeBrief {
  const scenario = detectLiveUatScenario(concept);
  const req = liveUatScenarioRequirements(scenario);
  const base: CreativeBrief = brief ?? {
    production_mode: "template_based",
    headline: undefined,
  };

  if (!req) return base;

  const conceptHeadline = extractConceptHeadline(concept);
  const headline =
    scenario === "B" && conceptHeadline
      ? conceptHeadline
      : base.headline?.trim() || conceptHeadline || undefined;

  return {
    ...base,
    production_mode: req.productionMode,
    background_source: req.backgroundSource ?? base.background_source,
    headline,
    featured_product_sku:
      req.featuredProductId === LIVE_UAT_PRODUCT_REFS.battery.id
        ? base.featured_product_sku ?? "ECON-BATT-001"
        : req.featuredProductId === LIVE_UAT_PRODUCT_REFS.fluid.id
          ? base.featured_product_sku ?? "DOT4"
          : base.featured_product_sku ?? null,
    // Clear invented offer language from supporting/CTA at persistence time.
    supporting_text: sanitizeScenarioSupporting(scenario, base.supporting_text),
    call_to_action: sanitizeScenarioCta(scenario, base.call_to_action),
    verified_product_facts: [],
  };
}

function sanitizeScenarioSupporting(
  scenario: LiveUatScenario,
  value: string | null | undefined
): string | undefined {
  const original = value?.trim() ?? "";
  const hadUnverified =
    /free battery|free check|certified|discount|warrant|special offer/i.test(
      original
    );
  const cleaned = stripClaims(original);
  if (scenario === "E" && (hadUnverified || !cleaned)) {
    return "Jamaica's wet season is hard on batteries. Stay prepared with Economy Line power.";
  }
  return cleaned ?? (original || undefined);
}

function sanitizeScenarioCta(
  scenario: LiveUatScenario,
  value: string | null | undefined
): string | undefined {
  const original = value?.trim() ?? "";
  if (hadOfferLanguage(original) || scenario === "E") {
    const cleaned = stripClaims(original);
    if (cleaned && !hadOfferLanguage(cleaned) && scenario !== "E") {
      return cleaned;
    }
    return "Visit Tropical Battery";
  }
  return stripClaims(original) ?? (original || undefined);
}

function hadOfferLanguage(value: string): boolean {
  return /free|certif|discount|warrant|book a today|special offer/i.test(value);
}

function stripClaims(value: string | null | undefined): string | null {
  if (!value) return null;
  const patterns = [
    /\bfree\s+battery\s+checks?\b/gi,
    /\bbook\s+a\s+free\b[^.!]*/gi,
    /\bget\s+a\s+free\b[^.!]*/gi,
    /\btropiad[-\s]?certified\b/gi,
    /\bcertifi(?:ed|cation|cations)\b/gi,
  ];
  let next = value;
  for (const pattern of patterns) next = next.replace(pattern, "");
  next = next
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/\b(get a and|upgrade to a|book a)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (
    !next ||
    next.length < 12 ||
    /free battery|free check|certified|discount|warrant|book a today|get a and/i.test(
      next
    )
  ) {
    return null;
  }
  return next;
}
