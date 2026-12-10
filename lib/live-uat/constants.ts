/** Markers embedded in Live UAT post concepts — never use on production posts. */
export const LIVE_UAT_MARKER_PHASE23 = "__PHASE23_LIVE_UAT__";
export const LIVE_UAT_MARKER_VALIDATION = "__PHASE24_VAL_UAT__";

/** All known Live UAT markers (publish/queue exclusion). */
export const LIVE_UAT_MARKERS = [
  LIVE_UAT_MARKER_PHASE23,
  LIVE_UAT_MARKER_VALIDATION,
] as const;

export type LiveUatProfileId = "phase23" | "validation" | "overstock_uat" | "final_uat";

export type LiveUatBudgetDefaults = {
  trend_research: number;
  ideation: number;
  caption: number;
  visual_prompt: number;
  claude_retry: number;
  flux_schnell: number;
  cloudflare: number;
};

export type LiveUatProfile = {
  id: LiveUatProfileId;
  label: string;
  marker: string;
  dir: string;
  conceptCount: number;
  /** When true, ideation is guided by fixed A–E scenario coverage. */
  scenarioGuided: boolean;
  budgetMax: LiveUatBudgetDefaults;
  usdCeiling: number;
};

export const LIVE_UAT_PROFILES: Record<LiveUatProfileId, LiveUatProfile> = {
  phase23: {
    id: "phase23",
    label: "Phase 2.3 scenario UAT (archived)",
    marker: LIVE_UAT_MARKER_PHASE23,
    dir: "reports/phase2-live-uat",
    conceptCount: 5,
    scenarioGuided: true,
    budgetMax: {
      trend_research: 1,
      ideation: 1,
      caption: 5,
      visual_prompt: 5,
      claude_retry: 2,
      flux_schnell: 2,
      cloudflare: 2,
    },
    usdCeiling: 1,
  },
  validation: {
    id: "validation",
    label: "Phase 3 controlled Content Workspace UAT (7-concept mix)",
    marker: LIVE_UAT_MARKER_VALIDATION,
    dir: "reports/phase3-controlled-uat",
    conceptCount: 7,
    scenarioGuided: false,
    budgetMax: {
      trend_research: 1,
      ideation: 1,
      caption: 7,
      visual_prompt: 7,
      claude_retry: 1,
      flux_schnell: 0,
      cloudflare: 7,
    },
    usdCeiling: 3,
  },
  overstock_uat: {
    id: "overstock_uat",
    label: "Final integrated 9-concept Overstock & Promotions UAT (2099-12-13)",
    marker: LIVE_UAT_MARKER_VALIDATION,
    dir: "reports/phase3-controlled-uat/overstock-2099-12-13",
    conceptCount: 9,
    scenarioGuided: false,
    budgetMax: {
      trend_research: 1,
      ideation: 1,
      caption: 9,
      visual_prompt: 9,
      claude_retry: 2,
      flux_schnell: 0,
      cloudflare: 7,
    },
    usdCeiling: 2,
  },
  final_uat: {
    id: "final_uat",
    label: "Final clean-slate end-to-end UAT with cinematic-kie video (2099-12-20)",
    marker: LIVE_UAT_MARKER_VALIDATION,
    dir: "reports/phase3-controlled-uat/final-2099-12-20",
    conceptCount: 9,
    scenarioGuided: false,
    budgetMax: {
      trend_research: 1,
      ideation: 1,
      caption: 10,
      visual_prompt: 10,
      claude_retry: 1,
      flux_schnell: 0,
      cloudflare: 15,
    },
    usdCeiling: 3,
  },
};

/** Active Live UAT profile — defaults to the fresh validation session. */
export function getActiveLiveUatProfile(): LiveUatProfile {
  const explicitWeek = (process.env.PHASE3_UAT_WEEK_START ?? "").trim();
  if (process.env.NODE_ENV !== "production" && explicitWeek === "2099-12-20") {
    return LIVE_UAT_PROFILES.final_uat;
  }
  const overstockFlag = (process.env.PHASE3_OVERSTOCK_UAT ?? "")
    .trim()
    .toLowerCase();
  if (
    process.env.NODE_ENV !== "production" &&
    (overstockFlag === "1" ||
      overstockFlag === "true" ||
      overstockFlag === "yes" ||
      overstockFlag === "on")
  ) {
    return LIVE_UAT_PROFILES.overstock_uat;
  }
  const raw = (process.env.CREATIVE_LIVE_UAT_PROFILE ?? "validation")
    .trim()
    .toLowerCase();
  if (raw === "phase23") return LIVE_UAT_PROFILES.phase23;
  if (raw === "overstock_uat") return LIVE_UAT_PROFILES.overstock_uat;
  if (raw === "final_uat") return LIVE_UAT_PROFILES.final_uat;
  return LIVE_UAT_PROFILES.validation;
}

/** @deprecated Prefer getActiveLiveUatProfile().marker — kept for older imports. */
export const LIVE_UAT_MARKER = LIVE_UAT_MARKER_VALIDATION;

/** @deprecated Prefer getActiveLiveUatProfile().dir */
export const LIVE_UAT_DIR = LIVE_UAT_PROFILES.validation.dir;

/** Confirmed inventory assets allowed as UAT-only product references (no active flip). */
export const LIVE_UAT_PRODUCT_REFS = {
  battery: {
    id: "19651e14-1861-4e6f-aed0-59a308ef76b8",
    sku: "96MP805L",
    name: "24700R-L / 24800L - 12V-ECONO BATTERY",
    role: "Allowlisted Economy Line battery PNG (inactive OK for UAT)",
  },
  fluid: {
    id: "4e0540cb-8132-49fc-b6dd-846402a52dd8",
    sku: "BFCB24X10-OZ-DOT4",
    name: "DOT4 BRAKE-FLUID 24x10oz",
    role: "Allowlisted Caribrake DOT4 JPEG (inactive OK for UAT)",
  },
} as const;

/** Legacy Phase 2.3 scenario guidance (phase23 profile only). */
export const LIVE_UAT_SCENARIO_GUIDANCE = `
Live UAT scenario coverage (generate exactly 5 Image concepts, one per scenario intent):
A) Protected product battery spotlight using Economy Line battery packaging fidelity.
B) Protected product retail promotion for DOT4 brake fluid bottle authenticity.
C) Template-based educational automotive maintenance infographic (no product photo required).
D) Freeform lifestyle brand-awareness scene (no exact packaging); production_mode freeform_generation.
E) Protected product with AI empty-background plate then authentic battery composite; include background_description that describes an EMPTY scene with no products/logos/text.

All concepts must be content_type Image (no Video). Include structured creative_brief on each concept with production_mode, creative_style, layout_id, aspect_ratio, and headline/supporting_text/call_to_action when possible.
`.trim();

/** Normal tropiAd weekly ideation guidance for validation E2E (7 concepts). */
export const LIVE_UAT_NORMAL_IDEATION_GUIDANCE = `
Generate exactly 7 Image concepts using the normal tropiAd ideation approach:
- Follow brand voice, trend brief angles, and inventory intelligence when relevant — trends inform, they do not dictate identical themes.
- Choose content_category (educational | promotional | engagement) from the marketing objective.
- Diversify across pillars (flexible, not rigid): product discovery, education, lifestyle, brand awareness, customer experience, engagement, commercial/fleet, seasonal, community storytelling, inventory opportunities.
- Avoid several concepts that say the same thing. Balance positive/aspirational with educational and problem-solving.
- Consider batteries, fluids, accessories, and commercial solutions — not only starter-battery anxiety.
- Choose production_mode yourself:
  - protected_product only when the concept explicitly promotes a specific inventory product, SKU, or overstock item that needs authentic packaging photography.
  - template_based for educational / graphic layouts that do not need AI plates.
  - freeform_generation for lifestyle, brand awareness, seasonal mood, and engagement scenes (Cloudflare plate + Sharp branding).
- Do not force a product photograph into every advertisement.
- Do not force a fixed product-to-general-content ratio.
- Artwork copy: headline 4–10 words; supporting_text optional and short; call_to_action optional (2–5 words) or null for photography-led logo+headline ads. Put detail in the caption later.
- Do not invent free checks, warranties, discounts, certifications, or superiority claims.
- All concepts must be content_type Image (no Video).
- Include structured creative_brief on each concept with production_mode, creative_style, layout_id, aspect_ratio, and concise artwork fields.
- When featuring a specific SKU, set featured_product_sku to that SKU code.
`.trim();
