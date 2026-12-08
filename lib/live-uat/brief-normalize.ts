import {
  parseCreativeBrief,
  type CreativeBrief,
} from "@/lib/creative/brief";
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

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeProductionMode(raw: unknown): ProductionMode | undefined {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((PRODUCTION_MODES as readonly string[]).includes(value)) {
    return value as ProductionMode;
  }
  if (value.includes("freeform")) return "freeform_generation";
  if (value.includes("template")) return "template_based";
  if (value.includes("premium") || value.includes("kontext")) {
    return "premium_reference";
  }
  if (
    value.includes("protected") ||
    value.includes("composite") ||
    value.includes("empty_background") ||
    value.includes("spotlight") ||
    value.includes("retail")
  ) {
    return "protected_product";
  }
  return undefined;
}

function normalizeCreativeStyle(
  raw: unknown,
  contentCategory?: string
): CreativeStyle | undefined {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((CREATIVE_STYLES as readonly string[]).includes(value)) {
    return value as CreativeStyle;
  }
  if (value.includes("lifestyle") || value.includes("awareness")) return "lifestyle";
  if (value.includes("retail") || value.includes("promo")) return "retail_promotion";
  if (value.includes("educat") || value.includes("infographic")) return "educational";
  if (value.includes("seasonal") || value.includes("rain")) return "seasonal";
  if (value.includes("premium") || value.includes("studio") || value.includes("hero")) {
    return "premium_studio";
  }
  if (value.includes("technical")) return "technical_highlight";
  if (contentCategory === "educational") return "educational";
  if (contentCategory === "promotional") return "retail_promotion";
  return undefined;
}

function normalizeLayoutId(raw: unknown, style?: CreativeStyle): LayoutId | undefined {
  const value = String(raw ?? "").trim().toLowerCase();
  if ((LAYOUT_IDS as readonly string[]).includes(value)) {
    return value as LayoutId;
  }
  if (value.includes("retail")) return "retail_promotion";
  if (value.includes("edu") || value.includes("infographic")) return "educational_graphic";
  if (value.includes("lifestyle") || value.includes("awareness")) {
    return "lifestyle_awareness";
  }
  if (value.includes("seasonal") || value.includes("composite")) {
    return "seasonal_campaign";
  }
  if (value.includes("tech")) return "technical_highlight";
  if (value.includes("spotlight") || value.includes("hero") || value.includes("product")) {
    return "product_spotlight";
  }
  switch (style) {
    case "retail_promotion":
      return "retail_promotion";
    case "educational":
      return "educational_graphic";
    case "lifestyle":
    case "customer_awareness":
      return "lifestyle_awareness";
    case "seasonal":
      return "seasonal_campaign";
    case "technical_highlight":
      return "technical_highlight";
    default:
      return undefined;
  }
}

function normalizeAspect(raw: unknown): AspectRatio | undefined {
  const value = String(raw ?? "").trim();
  if ((ASPECT_RATIOS as readonly string[]).includes(value)) {
    return value as AspectRatio;
  }
  return undefined;
}

function wantsAiEmptyPlate(rawMode: unknown, backgroundDescription: unknown): boolean {
  const mode = String(rawMode ?? "").toLowerCase();
  const bg = String(backgroundDescription ?? "").toLowerCase();
  if (mode.includes("empty_background") || mode.includes("composite")) return true;
  if (
    bg.includes("no products") &&
    bg.includes("no logos") &&
    (bg.includes("empty") || bg.includes("seamless"))
  ) {
    return true;
  }
  return false;
}

/**
 * Coerce Claude tool briefs that used invalid enums into schema-valid CreativeBriefs
 * without inventing marketing claims. Returns null only when nothing usable remains.
 */
export function normalizeLiveUatCreativeBrief(
  input: unknown,
  options?: { contentCategory?: string | null; concept?: string | null }
): CreativeBrief | null {
  const direct = parseCreativeBrief(input);
  if (direct) {
    return direct;
  }

  const row = asRecord(input);
  if (!row) return null;

  const rawMode = row.production_mode;
  const style = normalizeCreativeStyle(row.creative_style, options?.contentCategory ?? undefined);
  const production_mode = normalizeProductionMode(rawMode);
  const layout_id = normalizeLayoutId(row.layout_id, style);
  const aspect_ratio = normalizeAspect(row.aspect_ratio);
  const background_description =
    typeof row.background_description === "string"
      ? row.background_description.trim().slice(0, 500)
      : undefined;

  const candidate = {
    production_mode,
    creative_style: style,
    layout_id,
    aspect_ratio,
    featured_product_sku:
      typeof row.featured_product_sku === "string"
        ? row.featured_product_sku.trim().slice(0, 120)
        : null,
    headline:
      typeof row.headline === "string" ? row.headline.trim().slice(0, 120) : undefined,
    supporting_text:
      typeof row.supporting_text === "string"
        ? row.supporting_text.trim().slice(0, 240)
        : null,
    call_to_action:
      typeof row.call_to_action === "string"
        ? row.call_to_action.trim().slice(0, 80)
        : null,
    background_description: background_description || undefined,
    background_source: wantsAiEmptyPlate(rawMode, background_description)
      ? ("ai_empty_plate" as const)
      : production_mode === "protected_product"
        ? ("programmatic" as const)
        : undefined,
    verified_product_facts: Array.isArray(row.verified_product_facts)
      ? row.verified_product_facts
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim().slice(0, 240))
          .filter(Boolean)
          .slice(0, 12)
      : undefined,
  };

  const parsed = parseCreativeBrief(candidate);
  if (parsed) return parsed;

  // Last resort: concept-derived fallback only for headline if present.
  if (candidate.headline || options?.concept) {
    return parseCreativeBrief({
      ...candidate,
      headline:
        candidate.headline ||
        String(options?.concept ?? "Tropical Battery")
          .replace(/__PHASE23_LIVE_UAT__/g, "")
          .trim()
          .slice(0, 72),
      production_mode: candidate.production_mode ?? "template_based",
      creative_style: candidate.creative_style ?? "lifestyle",
      aspect_ratio: candidate.aspect_ratio ?? "1:1",
    });
  }

  return null;
}
