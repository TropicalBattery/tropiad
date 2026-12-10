import Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_MODEL } from "@/lib/agents/config";
import {
  assertClaudeBudget,
  estimateClaudeUsd,
} from "@/lib/video/cinematic/budget";
import {
  CINEMATIC_VIDEO_ENGINE,
  CLAUDE_MAX_STORYBOARD_USD,
  cinematicStoryboardSchema,
  type CinematicAdCategory,
  type CinematicStoryboard,
} from "@/lib/video/cinematic/types";

export type CinematicProductContext = {
  sku: string;
  name: string;
  photoUrl: string;
  verifiedSpecs: string[];
  quantityAvailable?: number | null;
};

export type CinematicPromotionContext = {
  title: string;
  approvedPriceJmd?: number | null;
  conditions?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
  isUatTestOffer?: boolean;
};

export type CinematicStoryboardRequest = {
  companyName: string;
  platform: string;
  concept: string;
  caption?: string | null;
  contentCategory?: string | null;
  headline?: string | null;
  supportingText?: string | null;
  callToAction?: string | null;
  campaignAngle?: string | null;
  targetAudience?: string | null;
  product?: CinematicProductContext | null;
  promotion?: CinematicPromotionContext | null;
  isOverstock?: boolean;
  existingClaudeUsd?: number;
  maxClaudeUsd?: number;
};

export type ClaudeStoryboardCompletion = {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
};

export type ClaudeStoryboardInvoker = (params: {
  model: string;
  system: string;
  userPrompt: string;
}) => Promise<ClaudeStoryboardCompletion>;

const ABSOLUTE_GUARANTEE_RE =
  /\b(every single time|100%\s+guaranteed|never\s+fails|guaranteed\s+to\s+start\s+every|always\s+starts\s+every\s+time)\b/i;

const UNSUPPORTED_ISLANDWIDE_RE =
  /\b(available\s+at\s+all\s+branches|in\s+stock\s+at\s+every\s+branch|available\s+across\s+all\s+branches)\b/i;

export function inferCinematicCategory(params: {
  contentCategory?: string | null;
  concept: string;
  isOverstock?: boolean;
  hasPromotion?: boolean;
  hasProduct?: boolean;
}): CinematicAdCategory {
  const raw = `${params.contentCategory ?? ""} ${params.concept}`.toLowerCase();
  if (params.isOverstock) return "overstock";
  if (params.hasPromotion || /\b(promo|offer|discount|special|save)\b/.test(raw)) {
    return "promotional";
  }
  if (/\b(fleet|commercial\s+vehicle|delivery\s+van|taxi|logistics)\b/.test(raw)) {
    return "fleet";
  }
  if (/\b(christmas|holiday|grand\s+market|season|summer|back\s+to\s+school|new\s+year)\b/.test(raw)) {
    return "seasonal";
  }
  if (/\b(cca|cranking|agm|efb|din-|fitment|voltage|plate|technical|spec)\b/.test(raw)) {
    return "technical";
  }
  if (/\b(educat|guide|how\s+to|tip|checklist|ev\s+or\s+hybrid|why\s+your)\b/.test(raw)) {
    return "educational";
  }
  if (params.hasProduct) return "product";
  return "lifestyle";
}

/**
 * Strip/soften absolute guarantee claims or unsupported all-branch claims
 * so storyboards stay strictly compliant with Tropical Battery ad standards.
 */
export function sanitizeStoryboardClaims(
  storyboard: CinematicStoryboard
): { storyboard: CinematicStoryboard; adjustments: string[] } {
  const adjustments: string[] = [];
  const cleanLine = (line: string, label: string): string => {
    let out = line;
    if (ABSOLUTE_GUARANTEE_RE.test(out)) {
      out = out.replace(
        ABSOLUTE_GUARANTEE_RE,
        "built for dependable performance"
      );
      adjustments.push(`Softened absolute guarantee in ${label}`);
    }
    if (UNSUPPORTED_ISLANDWIDE_RE.test(out)) {
      out = out.replace(
        UNSUPPORTED_ISLANDWIDE_RE,
        "check availability at your nearest branch"
      );
      adjustments.push(`Replaced unsupported all-branch claim in ${label}`);
    }
    return out;
  };

  const cleanedScenes = storyboard.scenes.map((scene) => {
    const narration = cleanLine(
      scene.narration,
      `Scene ${scene.scene_number} narration`
    );
    const captions = scene.captions.map((c, idx) =>
      cleanLine(c, `Scene ${scene.scene_number} caption ${idx + 1}`)
    );

    // Guard against AI video prompts requesting branded packaging or text
    let refPrompt = scene.reference_image_prompt;
    let motionPrompt = scene.video_motion_prompt;
    if (scene.type === "ai_video") {
      if (refPrompt && !/no\s+text/i.test(refPrompt)) {
        refPrompt = `${refPrompt}. No text, no logos, no branded battery packaging.`;
      }
      if (motionPrompt && !/no\s+text/i.test(motionPrompt)) {
        motionPrompt = `${motionPrompt}. Realistic subtle motion, no text, no logos.`;
      }
    }

    return {
      ...scene,
      narration,
      captions,
      reference_image_prompt: refPrompt,
      video_motion_prompt: motionPrompt,
    };
  });

  const closingCta = {
    headline: cleanLine(storyboard.closing_cta.headline, "closing headline"),
    cta_text: cleanLine(storyboard.closing_cta.cta_text, "closing CTA"),
    tagline: cleanLine(storyboard.closing_cta.tagline, "closing tagline"),
  };

  return {
    storyboard: {
      ...storyboard,
      engine: CINEMATIC_VIDEO_ENGINE,
      scenes: cleanedScenes,
      closing_cta: closingCta,
    },
    adjustments,
  };
}

export function buildStoryboardPrompts(req: CinematicStoryboardRequest): {
  system: string;
  userPrompt: string;
  category: CinematicAdCategory;
} {
  const category = inferCinematicCategory({
    contentCategory: req.contentCategory,
    concept: req.concept,
    isOverstock: req.isOverstock,
    hasPromotion: Boolean(req.promotion),
    hasProduct: Boolean(req.product),
  });

  const productBlock = req.product
    ? [
        `- Featured Product: ${req.product.name} (SKU: ${req.product.sku})`,
        `- Confirmed Authentic Product Photograph: AVAILABLE (will be composited programmatically in Scene 5 — NEVER ask AI video/image models to draw the battery or packaging!)`,
        `- Verified Specifications: ${req.product.verifiedSpecs.join(", ") || req.product.name}`,
      ].join("\n")
    : "- Featured Product: None (general brand/lifestyle/educational commercial; Scene 5 showcases a clean brand value graphic with Tropical Battery styling — do NOT invent any SKU or product specs).";

  const promoBlock = req.promotion
    ? [
        `- Approved Promotion: ${req.promotion.title}`,
        req.promotion.approvedPriceJmd != null
          ? `- Approved Offer Price: J$${req.promotion.approvedPriceJmd.toLocaleString()}`
          : "- Price: None (do NOT invent any price or discount)",
        req.promotion.conditions
          ? `- Conditions: ${req.promotion.conditions}`
          : null,
        req.promotion.validFrom || req.promotion.validUntil
          ? `- Valid Window: ${req.promotion.validFrom ?? ""} to ${req.promotion.validUntil ?? ""}`.trim()
          : null,
      ]
        .filter(Boolean)
        .join("\n")
    : "- Promotion / Pricing: NONE. Do NOT invent any price, discount, promotional offer, or warranty duration.";

  const system = `You are an award-winning commercial director and senior copywriter producing a 27-29 second vertical (9:16) commercial storyboard for ${req.companyName} in Jamaica.

STRICT ADVERTISING ACCURACY & BRAND RULES:
${productBlock}
${promoBlock}
- Availability claims: NEVER claim availability "across all branches" or "at every branch" unless explicitly supplied. Use "Check availability at your nearest Tropical Battery branch" (or the approved promotion's exact participating-branch condition).
- Reliability claims: NEVER use absolute guarantees like "every single time", "never fails", or "100% guaranteed". Use credible commercial language like "built for dependable starts" or "proven starting power".
- Vehicle compatibility: NEVER invent unsupported vehicle makes/models or claims beyond verified product specifications.
- Overstock confidentiality: NEVER announce "excess inventory", "overstock clearance", stock counts, or landed cost.

PRODUCTION ARCHITECTURE (PROVEN DIN-66 V2 BENCHMARK):
- Exactly 6 scenes totaling 27-29 seconds (vertical 9:16, 1080x1920, 30fps).
- Scenes 1-4 (type: "ai_video", 5.0 seconds each = 20.0 seconds of real moving footage):
  - Driven by 4 single-shot photorealistic vertical 9:16 reference images (NEVER split-screen) animated by Seedance 1.0 Pro Fast.
  - Strict visual continuity across Scenes 1-4 (consistent characters, vehicle, wardrobe, Jamaican setting & lighting).
  - NEVER ask the image or video model to generate Tropical Battery logos, text, labels, or product packaging.
- Scene 5 (type: "product_hero", 5.0-6.0 seconds):
  - Programmatically composited via Sharp + FFmpeg on a rich dark studio stage (#0E1015) with brand-red (#D32F2F) accents.
  - If a confirmed product is provided above, composites the actual confirmed product PNG untouched with verified specs only.
- Scene 6 (type: "brand_closing", 4.0-4.5 seconds):
  - Official Tropical Battery logo, crisp headline, clear CTA, tagline.
- Narration budget: 50-62 words total across all 6 scenes (~2.1 words/sec) so narration never overlaps between scenes.
- On-screen captions: 1-2 short punchy phrases per scene (<= 6 words each).

Return ONLY valid JSON matching the requested schema.`;

  const userPrompt = `Create a complete, original commercial storyboard JSON driven strictly by this approved marketing concept:

Approved Concept:
${req.concept}
${req.headline ? `\nHeadline: ${req.headline}` : ""}
${req.supportingText ? `\nSupporting Text: ${req.supportingText}` : ""}
${req.callToAction ? `\nRequested CTA: ${req.callToAction}` : ""}
${req.campaignAngle ? `\nCampaign Angle: ${req.campaignAngle}` : ""}
${req.targetAudience ? `\nTarget Audience: ${req.targetAudience}` : ""}
${req.caption ? `\nCompanion Caption Context: ${req.caption}` : ""}
Platform: ${req.platform}
Ad Category: ${category}

Return strictly valid JSON with keys (EVERY scene object MUST contain ALL listed fields):
{
  "engine": "cinematic-kie",
  "title": "string",
  "category": "${category}",
  "product": { "sku": string|null, "name": string|null, "verified_specs": string[] } | null,
  "creative_concept": "string",
  "visual_continuity_bible": { "vehicle": "string", "protagonist": "string", "setting_and_lighting": "string" },
  "audio_direction": { "voice_profile": "string", "music_direction": "string", "sfx_cues": [{ "time_sec": number, "description": "string" }] },
  "scenes": [
    {
      "scene_number": 1,
      "type": "ai_video",
      "title": "short scene title",
      "duration_sec": 5.0,
      "narrative_purpose": "role in story arc",
      "visual_description": "concrete single-shot vertical 9:16 visual description",
      "camera_direction": "smooth camera framing and movement",
      "reference_image_prompt": "photorealistic vertical 9:16 still prompt (required for ai_video; null for product_hero and brand_closing)",
      "video_motion_prompt": "subtle realistic motion prompt (required for ai_video; null for product_hero and brand_closing)",
      "authentic_product_placement": "describe authentic product or brand placement (e.g. 'None in live-action frame; product composited in Scene 5')",
      "narration": "concise natural spoken line for this scene",
      "captions": ["short punchy phrase <= 6 words"],
      "transition_out": "crossfade",
      "transition_duration_sec": 0.35
    }
  ],
  "closing_cta": { "headline": "string", "cta_text": "string", "tagline": "string" }
}
Rules for scenes array:
- Exactly 6 scenes numbered 1..6:
  - Scenes 1-4: "type": "ai_video", "duration_sec": 5.0, non-null "reference_image_prompt" and "video_motion_prompt"
  - Scene 5: "type": "product_hero", "duration_sec": 5.5, "reference_image_prompt": null, "video_motion_prompt": null
  - Scene 6: "type": "brand_closing", "duration_sec": 4.2, "reference_image_prompt": null, "video_motion_prompt": null, "captions": []
- Allowed "transition_out" values ONLY: "crossfade" | "smooth_cut" | "fade_black" | "smoothleft"`;

  return { system, userPrompt, category };
}

async function defaultClaudeInvoker(params: {
  model: string;
  system: string;
  userPrompt: string;
}): Promise<ClaudeStoryboardCompletion> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("ANTHROPIC_API_KEY is missing; cannot generate cinematic storyboard.");
  }
  const client = new Anthropic({ apiKey });
  const response = await client.messages.create({
    model: params.model,
    max_tokens: 5500,
    temperature: 0.5,
    system: params.system,
    messages: [{ role: "user", content: params.userPrompt }],
  });
  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text content for cinematic storyboard.");
  }
  return {
    rawText: textBlock.text,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
}

const ALLOWED_TRANSITIONS = new Set([
  "crossfade",
  "smooth_cut",
  "fade_black",
  "smoothleft",
]);

function strOrFallback(v: unknown, fallback: string): string {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback;
}

function normalizeRawStoryboard(
  raw: Record<string, unknown>,
  req: CinematicStoryboardRequest
): Record<string, unknown> {
  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const scenes = rawScenes.map((entry, idx) => {
    const s = (entry && typeof entry === "object"
      ? entry
      : {}) as Record<string, unknown>;
    const sceneNum =
      typeof s.scene_number === "number" && Number.isFinite(s.scene_number)
        ? Math.round(s.scene_number)
        : idx + 1;
    const rawType = typeof s.type === "string" ? s.type : "";
    const type =
      rawType === "ai_video" ||
      rawType === "product_hero" ||
      rawType === "brand_closing"
        ? rawType
        : sceneNum <= 4
          ? "ai_video"
          : sceneNum === 5
            ? "product_hero"
            : "brand_closing";
    const visualDesc = strOrFallback(
      s.visual_description ?? s.visual ?? s.description ?? s.scene_description,
      `Scene ${sceneNum} visual sequence for ${req.companyName}`
    );
    const rawCaptions = s.captions ?? s.on_screen_captions ?? s.caption;
    let captions: string[] = [];
    if (Array.isArray(rawCaptions)) {
      captions = rawCaptions
        .map((c) => (typeof c === "string" ? c.trim() : typeof c === "object" && c && "text" in c ? String((c as { text: unknown }).text).trim() : ""))
        .filter(Boolean)
        .slice(0, 3)
        .map((c) => c.slice(0, 90));
    } else if (typeof rawCaptions === "string" && rawCaptions.trim()) {
      captions = [rawCaptions.trim().slice(0, 90)];
    }
    if (type === "brand_closing") captions = [];

    const rawTrans = typeof s.transition_out === "string" ? s.transition_out : "";
    const transitionOut = ALLOWED_TRANSITIONS.has(rawTrans)
      ? rawTrans
      : "crossfade";

    return {
      scene_number: sceneNum,
      type,
      title: strOrFallback(s.title ?? s.name, `Scene ${sceneNum}`),
      duration_sec:
        typeof s.duration_sec === "number" && Number.isFinite(s.duration_sec)
          ? Math.min(10, Math.max(2, s.duration_sec))
          : type === "ai_video"
            ? 5.0
            : type === "product_hero"
              ? 5.5
              : 4.2,
      narrative_purpose: strOrFallback(
        s.narrative_purpose ?? s.purpose,
        `Advance the commercial story in scene ${sceneNum}`
      ),
      visual_description: visualDesc,
      camera_direction: strOrFallback(
        s.camera_direction ?? s.camera,
        "Smooth steady vertical 9:16 commercial framing"
      ),
      reference_image_prompt:
        type === "ai_video"
          ? strOrFallback(
              s.reference_image_prompt ?? s.image_prompt ?? s.still_prompt,
              `${visualDesc}. Photorealistic vertical 9:16 photography, no text, no logos.`
            )
          : null,
      video_motion_prompt:
        type === "ai_video"
          ? strOrFallback(
              s.video_motion_prompt ?? s.motion_prompt ?? s.video_prompt,
              `Smooth cinematic camera push-in with natural motion: ${visualDesc}. No text, no logos.`
            )
          : null,
      authentic_product_placement: strOrFallback(
        s.authentic_product_placement ?? s.product_placement,
        type === "product_hero"
          ? "Programmatic brand/product hero stage composited via Sharp and FFmpeg."
          : "No product packaging generated in live-action frame."
      ),
      narration: strOrFallback(
        s.narration ?? s.voiceover ?? s.voice_over,
        `Tropical Battery — built for dependable power in Jamaica.`
      ),
      captions,
      transition_out: transitionOut,
      transition_duration_sec:
        typeof s.transition_duration_sec === "number" &&
        Number.isFinite(s.transition_duration_sec)
          ? Math.min(1.2, Math.max(0, s.transition_duration_sec))
          : 0.35,
    };
  });

  return {
    ...raw,
    scenes,
  };
}

export async function generateCinematicStoryboard(
  req: CinematicStoryboardRequest,
  invoker: ClaudeStoryboardInvoker = defaultClaudeInvoker
): Promise<{
  storyboard: CinematicStoryboard;
  claudeUsd: number;
  inputTokens: number;
  outputTokens: number;
  adjustments: string[];
}> {
  const maxUsd = req.maxClaudeUsd ?? CLAUDE_MAX_STORYBOARD_USD;
  const existingUsd = req.existingClaudeUsd ?? 0;
  // Pre-flight guard before even calling Claude
  assertClaudeBudget(existingUsd, 0.02, maxUsd);

  const { system, userPrompt } = buildStoryboardPrompts(req);
  const completion = await invoker({
    model: CLAUDE_MODEL,
    system,
    userPrompt,
  });

  const claudeUsd = estimateClaudeUsd(
    completion.inputTokens,
    completion.outputTokens
  );
  assertClaudeBudget(existingUsd, claudeUsd, maxUsd);

  const trimmed = completion.rawText.trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Claude storyboard response did not contain a valid JSON object.");
  }

  const rawObj = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as Record<
    string,
    unknown
  >;
  const normalizedObj = normalizeRawStoryboard(rawObj, req);
  const parsed = cinematicStoryboardSchema.parse({
    ...normalizedObj,
    engine: CINEMATIC_VIDEO_ENGINE,
  });

  const aiScenes = parsed.scenes.filter((s) => s.type === "ai_video");
  if (aiScenes.length < 1 || aiScenes.length > 4) {
    throw new Error(
      `Storyboard must contain between 1 and 4 ai_video scenes (got ${aiScenes.length}).`
    );
  }

  // Enforce exact verified product association (never let Claude invent a wrong SKU)
  if (req.product) {
    parsed.product = {
      sku: req.product.sku,
      name: req.product.name,
      verified_specs: req.product.verifiedSpecs,
    };
  } else {
    parsed.product = null;
  }

  const { storyboard, adjustments } = sanitizeStoryboardClaims(parsed);
  return {
    storyboard,
    claudeUsd,
    inputTokens: completion.inputTokens,
    outputTokens: completion.outputTokens,
    adjustments,
  };
}
