/**
 * Offline concept → Storyboard V2 builder for controlled UAT / local V3.
 * Reuses motion profiles via materializeStoryboardV2FromToolPayload.
 * Does not call Claude or paid providers.
 */
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import {
  buildDefaultVideoAssetCatalog,
  type VideoAssetCatalog,
} from "@/lib/video/programmatic/assets";
import { materializeStoryboardV2FromToolPayload } from "@/lib/video/programmatic/storyboard-v2";
import type { StoryboardV2 } from "@/lib/video/programmatic/v2/types";

export type ConceptStoryboardInput = {
  concept: string;
  caption?: string | null;
  headline?: string | null;
  supportingText?: string | null;
  callToAction?: string | null;
  catalog?: VideoAssetCatalog;
  /** Verified confirmed product asset id in `catalog.products` (never fabricated). */
  featuredProductAssetId?: string | null;
  featuredProductName?: string | null;
};

function clean(text: string | null | undefined, max = 72): string {
  const stripped = stripInternalUatMarkers(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return "";
  return stripped.length <= max ? stripped : `${stripped.slice(0, max - 1).trim()}…`;
}

function detectKind(
  concept: string
): "grand_market" | "educational_power" | "educational_care" | "lifestyle" | "product" {
  const c = concept.toLowerCase();
  if (/grand market|boxing day|boxing-day|festive|christmas eve|night culture/.test(c)) {
    return "grand_market";
  }
  if (/fuel|efficiency|alternator|charging|cost-conscious|battery health/.test(c)) {
    return "educational_power";
  }
  if (/educat|heat|terminal|tip|maintain|care|short trip/.test(c)) {
    return "educational_care";
  }
  if (/lifestyle|journey|road|travel|arrive/.test(c)) {
    return "lifestyle";
  }
  return "product";
}

/**
 * Build a V2 storyboard from the approved marketing concept (and optional caption/brief cues).
 */
export function buildStoryboardFromMarketingConcept(
  input: ConceptStoryboardInput
): StoryboardV2 {
  const catalog = input.catalog ?? buildDefaultVideoAssetCatalog();
  const concept = clean(input.concept, 220) || "Tropical Battery campaign video";
  const kind = detectKind(input.concept);
  const cta =
    clean(input.callToAction, 28) ||
    (kind === "grand_market" ? "Keep the vibes alive" : "Ask an expert");

  if (kind === "grand_market") {
    return materializeStoryboardV2FromToolPayload({
      catalog,
      payload: {
        id: "gm-boxing-day",
        objective:
          "Celebrate Jamaican Grand Market / Boxing Day night culture with joyful festive energy.",
        concept,
        audience: "Jamaican families and drivers during Christmas week",
        style: "Festive cultural short-form",
        durationTargetSeconds: 15,
        cta,
        assetIds: [catalog.logo.id],
        scenes: [
          {
            id: "glow",
            durationSeconds: 4.5,
            message: "Grand Market night is here",
            headline: "Grand Market night is here",
            supporting: "Warm lights, music, and Christmas Eve energy",
            includeProduct: false,
            background: "studio_dark",
            graphicHint: "accent",
          },
          {
            id: "vibes",
            durationSeconds: 5,
            message: "Keep di vibes alive all night",
            headline: "Keep di vibes alive all night",
            supporting: "Cars parked, sound systems running, joy in the streets",
            includeProduct: false,
            background: "studio_blue",
            graphicHint: "none",
          },
          {
            id: "ready",
            durationSeconds: 5.5,
            message: "Power ready for Boxing Day",
            headline: "Power ready for Boxing Day",
            supporting: "Tropical Battery — islandwide confidence",
            includeProduct: false,
            includeCta: true,
            background: "brand_red",
            graphicHint: "none",
          },
        ],
      },
    });
  }

  if (kind === "educational_power") {
    return materializeStoryboardV2FromToolPayload({
      catalog,
      payload: {
        id: "edu-battery-system",
        objective:
          "Explain accurate links between battery condition, starting reliability, and charging-system demand.",
        concept,
        audience: "Cost-conscious Jamaican drivers",
        style: "Educational motion graphics",
        durationTargetSeconds: 15,
        cta: clean(input.callToAction, 28) || "Talk to our team",
        assetIds: [catalog.logo.id],
        scenes: [
          {
            id: "start",
            durationSeconds: 4.5,
            message: "A healthy 12V battery starts strong",
            headline: "A healthy 12V battery starts strong",
            supporting: "Reliable starts matter most on busy December roads",
            includeProduct: false,
            background: "studio_dark",
            graphicHint: "step",
          },
          {
            id: "charge",
            durationSeconds: 5,
            message: "Weak batteries raise charging demand",
            headline: "Weak batteries raise charging demand",
            supporting:
              "The charging system works harder to restore a low battery",
            includeProduct: false,
            background: "studio_blue",
            graphicHint: "thermo",
          },
          {
            id: "check",
            durationSeconds: 5.5,
            message: "Check battery health before peak travel",
            headline: "Check battery health before peak travel",
            supporting: "Clean terminals and ask an expert islandwide",
            includeProduct: false,
            includeCta: true,
            background: "studio_dark",
            graphicHint: "terminal",
          },
        ],
      },
    });
  }

  if (kind === "educational_care") {
    return materializeStoryboardV2FromToolPayload({
      catalog,
      payload: {
        id: "edu-care-tips",
        objective: "Three accurate battery-care tips with motion graphics.",
        concept,
        audience: "Drivers seeking maintenance guidance",
        style: "Educational motion graphics",
        durationTargetSeconds: 15,
        cta: clean(input.callToAction, 28) || "Ask an expert",
        assetIds: [catalog.logo.id],
        scenes: [
          {
            id: "heat",
            durationSeconds: 4.5,
            message: "Heat drains batteries faster",
            headline: "Heat drains batteries faster",
            supporting: "Park in shade when you can — heat speeds self-discharge.",
            includeProduct: false,
            background: "studio_dark",
            graphicHint: "thermo",
          },
          {
            id: "short-trips",
            durationSeconds: 4.5,
            message: "Short trips need fuller charges",
            headline: "Short trips need fuller charges",
            supporting:
              "Brief drives may not fully recharge — take a longer run weekly when you can.",
            includeProduct: false,
            background: "studio_blue",
            graphicHint: "trip",
          },
          {
            id: "terminals",
            durationSeconds: 6,
            message: "Clean terminals keep power flowing",
            headline: "Clean terminals keep power flowing",
            supporting:
              "Check connections each season and ask a technician if unsure.",
            includeProduct: false,
            includeCta: true,
            background: "studio_dark",
            graphicHint: "terminal",
          },
        ],
      },
    });
  }

  // Lifestyle / product fallbacks stay concept-labelled (not demo copy).
  // When a verified confirmed product asset is supplied in catalog, inject it
  // into product scenes — NEVER fabricate or substitute when absent.
  const verifiedProduct = input.featuredProductAssetId
    ? catalog.products.find((p) => p.id === input.featuredProductAssetId) ?? null
    : null;
  const hasVerifiedProduct = Boolean(verifiedProduct);
  const headline =
    clean(input.headline, 48) ||
    clean(input.featuredProductName, 48) ||
    clean(concept.split(/[.!—]/)[0], 48) ||
    "Tropical Battery";
  const supporting = clean(input.supportingText, 64) || undefined;

  return materializeStoryboardV2FromToolPayload({
    catalog,
    payload: {
      id: hasVerifiedProduct ? "concept-product-spotlight" : "concept-general",
      objective: hasVerifiedProduct
        ? "Concept-specific product spotlight using verified product photograph"
        : "Concept-specific promotional short",
      concept,
      audience: "Tropical Battery customers",
      style: hasVerifiedProduct
        ? "Product spotlight motion graphics"
        : "Brand motion graphics",
      durationTargetSeconds: 12,
      cta,
      assetIds: hasVerifiedProduct
        ? [catalog.logo.id, verifiedProduct!.id]
        : [catalog.logo.id],
      scenes: [
        {
          id: "open",
          durationSeconds: 4,
          message: headline,
          headline,
          supporting,
          includeProduct: hasVerifiedProduct,
          background: "studio_dark",
          graphicHint: "accent",
        },
        {
          id: "point",
          durationSeconds: 4,
          message: clean(concept, 48) || headline,
          headline: clean(concept, 48) || headline,
          includeProduct: hasVerifiedProduct,
          background: "studio_blue",
          graphicHint: "none",
        },
        {
          id: "close",
          durationSeconds: 4,
          message: "Tropical Battery — islandwide",
          headline: "Tropical Battery — islandwide",
          includeProduct: false,
          includeCta: true,
          background: "brand_red",
          graphicHint: "none",
        },
      ],
    },
  });
}
