import { CLAUDE_MODEL, getAnthropicClient } from "@/lib/agents/config";
import {
  estimateClaudeCost,
  logCostEvent,
} from "@/lib/agents/cost-tracking";
import { getRecentRejectionSummary } from "@/lib/agents/rejection-feedback";
import {
  getAnthropicTextBlocks,
  getAnthropicToolInput,
  parseStructuredJson,
} from "@/lib/agents/structured-json";
import { renderTrendBriefBullets } from "@/lib/agents/trend-scout";
import type { TrendBrief } from "@/lib/agents/types";
import type { SuggestedTimeTag } from "@/lib/agents/scheduling-heuristics";
import {
  creativeBriefPromptContract,
  parseCreativeBrief,
  type CreativeBrief,
} from "@/lib/creative/brief";
import {
  coerceContentTypeForIdeation,
  isCarouselProductionEnabled,
  isVideoProductionEnabled,
} from "@/lib/creative/capabilities";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig, Json } from "@/lib/supabase/types";
import { buildBrandVoiceContext } from "@/lib/agents/brand-voice-context";
import {
  countClaudeInputTokens,
  STANDALONE_CAPTION_MAX_OUTPUT_TOKENS,
  STANDALONE_CONCEPT_MAX_OUTPUT_TOKENS,
  withStandalonePaidClaudeCall,
  type StandaloneBudgetController,
} from "@/lib/overstock/generate-ad-now-budget";
import { getRelevantHolidays } from "@/lib/utils/holiday-dates";
import { formatIndustries } from "@/lib/validations/brand-config-normalize";
import { parseVisualAudienceProfile } from "@/lib/validations/visual-audience";
import type { VisualAudienceProfile } from "@/lib/validations/visual-audience";

export type Platform = "instagram" | "linkedin" | "x" | "facebook";

type CaptionResult = {
  caption: string;
  hashtags: string[];
};

type ConceptResult = {
  platform: string;
  concept: string;
  content_type: string;
  content_category: string;
  suggested_time_tag: SuggestedTimeTag;
};

type RawConceptResult = {
  platform: string;
  concept: string;
  content_type: string;
  content_category?: string;
  suggested_time_tag?: string;
  voice_over?: string | null;
  creative_brief?: unknown;
};

const PLATFORM_LABELS: Record<Platform, string> = {
  instagram: "Instagram",
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
};

const PLATFORM_CONSTRAINTS: Record<Platform, string> = {
  instagram:
    "Engaging, 150-200 words, storytelling tone, include 5-10 relevant hashtags.",
  linkedin:
    "Professional insight, 100-150 words, value-driven, include 3-5 hashtags.",
  x: "Punchy and concise, maximum 240 characters total, include 2-3 hashtags.",
  facebook:
    "Conversational, 100-150 words, community-focused, include 3-5 hashtags.",
};

function parseJsonFromResponse<T>(text: string): T {
  const extracted = parseStructuredJson<T>(text);
  if (extracted.truncated) {
    throw new Error(
      "Claude JSON appears truncated; refusing incomplete marketing data."
    );
  }
  return extracted.value;
}

function normalizeHashtags(hashtags: string[]): string[] {
  return hashtags.map((tag) => tag.replace(/^#+/, "").trim()).filter(Boolean);
}

export function buildCaptionSystemPrompt(brand: BrandConfig): string {
  const today = new Date().toISOString().slice(0, 10);

  return [
    "You are an expert social media copywriter.",
    "Write on-brand captions that match the client's voice exactly.",
    "",
    buildBrandVoiceContext(brand),
    "",
    `Target audience: ${brand.target_audience}`,
    `Unique selling point: ${brand.unique_selling_point}`,
    `Today's date (UTC): ${today}. Reflect current season only when relevant.`,
    "",
    "Caption quality rules:",
    "- Keep captions concise and engaging for social scrolling.",
    "- Prefer authentic Jamaican/Caribbean context when it fits the brand.",
    "- Include one clear call to action when appropriate.",
    "- Avoid repetitive marketing clichés and filler hype.",
    "- Do not invent free battery checks, discounts, warranties, certifications, hurricane-season offers, or other promotions unless they appear in verified brand materials.",
    "- If seasonal weather messaging is used, keep it factual and non-alarmist; flag speculative storm claims for human review.",
    "",
    "Return ONLY valid JSON with this shape:",
    '{ "caption": "...", "hashtags": ["tag1", "tag2"] }',
    "Do not include # in hashtag values.",
  ].join("\n");
}

export function buildCaptionUserPrompt(
  platform: Platform,
  concept: string
): string {
  const label = PLATFORM_LABELS[platform];
  const constraints = PLATFORM_CONSTRAINTS[platform];

  return [
    `Platform: ${label}`,
    `Concept: ${concept}`,
    "",
    "Platform constraints:",
    constraints,
    "",
    "Write the caption and hashtags now.",
  ].join("\n");
}

export async function fetchBrandConfig(companyId: string): Promise<BrandConfig> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("brand_configs")
    .select("*")
    .eq("company_id", companyId)
    .single();

  if (error || !data) {
    throw new Error(
      error?.message ?? `Brand config not found for company ${companyId}.`
    );
  }

  return data;
}

export async function generateCaption(
  companyId: string,
  postId: string,
  platform: Platform,
  concept: string,
  options?: { standaloneBudget?: StandaloneBudgetController }
): Promise<CaptionResult> {
  const brand = await fetchBrandConfig(companyId);
  const anthropic = getAnthropicClient();

  const { isPhase3ControlledUatEnabled } = await import(
    "@/lib/phase3-uat/controlled"
  );
  const { isLiveUatConcept } = await import("@/lib/live-uat/isolation");
  if (isPhase3ControlledUatEnabled() || isLiveUatConcept(concept)) {
    const { consumePhase3ControlledBudget, assertPhase3ClaudeCeiling } =
      await import("@/lib/phase3-uat/spend");
    if (isPhase3ControlledUatEnabled()) {
      consumePhase3ControlledBudget("caption", "Phase 3 controlled UAT caption");
      assertPhase3ClaudeCeiling(0.05, "Phase 3 controlled UAT caption");
    }
  }

  const captionSystem = buildCaptionSystemPrompt(brand);
  const captionUser = buildCaptionUserPrompt(platform, concept);
  const createCaption = () =>
    anthropic.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: STANDALONE_CAPTION_MAX_OUTPUT_TOKENS,
      system: captionSystem,
      messages: [
        {
          role: "user",
          content: captionUser,
        },
      ],
    });

  const response = options?.standaloneBudget
    ? await withStandalonePaidClaudeCall({
        budget: options.standaloneBudget,
        step: "caption",
        inputTokens: await countClaudeInputTokens({
          countTokens: (body) =>
            anthropic.messages.countTokens(
              body as unknown as Parameters<
                typeof anthropic.messages.countTokens
              >[0]
            ),
          body: {
            model: CLAUDE_MODEL,
            system: captionSystem,
            messages: [{ role: "user", content: captionUser }],
          },
        }),
        maxOutputTokens: STANDALONE_CAPTION_MAX_OUTPUT_TOKENS,
        call: createCaption,
        actualCostUsd: (result) =>
          result.usage
            ? estimateClaudeCost(
                result.usage.input_tokens,
                result.usage.output_tokens
              )
            : null,
      })
    : await createCaption();

  if (response.usage && isPhase3ControlledUatEnabled()) {
    const { recordPhase3ClaudeUsage } = await import("@/lib/phase3-uat/spend");
    recordPhase3ClaudeUsage({
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      label: "Phase 3 controlled UAT caption",
    });
  }

  if (response.usage) {
    const supabaseForCost = createAdminClient();
    const { data: postMeta } = await supabaseForCost
      .from("posts")
      .select("run_id")
      .eq("id", postId)
      .maybeSingle();
    await logCostEvent({
      companyId,
      runId: postMeta?.run_id ?? null,
      postId,
      provider: "claude",
      model: CLAUDE_MODEL,
      stepName: "caption",
      estimatedCostUsd: estimateClaudeCost(
        response.usage.input_tokens,
        response.usage.output_tokens
      ),
    });
  }

  const textBlock = response.content.find((block) => block.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned an empty response.");
  }

  const parsed = parseJsonFromResponse<CaptionResult>(textBlock.text);
  if (!parsed.caption || !Array.isArray(parsed.hashtags)) {
    throw new Error("Claude response missing caption or hashtags.");
  }

  const result: CaptionResult = {
    caption: parsed.caption.trim(),
    hashtags: normalizeHashtags(parsed.hashtags),
  };

  const supabase = createAdminClient();
  const { error: updateError } = await supabase
    .from("posts")
    .update({
      caption: result.caption,
      hashtags: result.hashtags,
      pipeline_stage: "visual",
    })
    .eq("id", postId)
    .eq("company_id", companyId);

  if (updateError) {
    throw new Error(`Failed to update post: ${updateError.message}`);
  }

  return result;
}

function buildConceptsSystemPrompt(brand: BrandConfig): string {
  const activePlatforms =
    brand.active_platforms.length > 0
      ? brand.active_platforms.join(", ")
      : "Instagram, LinkedIn, X, Facebook";

  return [
    "You are a senior social media strategist generating weekly post concepts.",
    "",
    buildBrandVoiceContext(brand),
    "",
    `Target audience: ${brand.target_audience}`,
    `Industry: ${formatIndustries(brand.industry)}`,
    `Topics to cover: ${brand.topics_to_cover.join(", ") || "General brand themes"}`,
    `Topics to avoid: ${brand.topics_to_avoid.join(", ") || "None specified"}`,
    "",
    `Active platforms: ${activePlatforms}`,
    `Content mix — Promotional: ${brand.promotional_pct}%, Educational: ${brand.educational_pct}%, Engagement: ${brand.engagement_pct}%`,
    "",
    "Generate exactly 7 post concepts as a JSON array.",
    "Each object must follow this exact structure:",
    `{ "platform": "Instagram", "concept": "Full concept description here", "content_type": "${allowedContentTypesForPrompt()}", "content_category": "educational" | "promotional" | "engagement", "suggested_time_tag": "morning" | "midday" | "evening" | "anytime", "voice_over": "script here max 15 words" | null, "creative_brief": { optional structured brief } }`,
    "voice_over rules:",
    "- Required on every object — use null for Image and Carousel concepts",
    ...(isVideoProductionEnabled()
      ? [
          "- Required for ALL Video concepts — set `voice_over` to a short script string (max 15 words), or null only for atmospheric/cinematic Video",
          "- At least 2 of the Video concepts must have a non-null voice_over",
        ]
      : [
          "- Video production is disabled — do not emit content_type Video. Use Image stills for motion-oriented ideas.",
        ]),
    ...(!isCarouselProductionEnabled()
      ? [
          "- Multi-slide Carousel production is disabled — do not emit content_type Carousel. Use Image for multi-panel educational ideas.",
        ]
      : []),
    ...(() => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const controlled = require("@/lib/phase3-uat/controlled") as {
          isPhase3ControlledUatEnabled: () => boolean;
          phase3ControlledUatMixGuidance: () => string;
        };
        return controlled.isPhase3ControlledUatEnabled()
          ? [controlled.phase3ControlledUatMixGuidance()]
          : [];
      } catch {
        return [];
      }
    })(),
    `content_type must be one of: ${allowedContentTypesForPrompt()}.`,
    "content_category must be one of: educational, promotional, engagement.",
    "suggested_time_tag must be one of: morning, midday, evening, anytime.",
    "Choose suggested_time_tag from content nature (e.g. morning prep routine -> morning, lunch special -> midday, dinner ambiance -> evening, FAQ still -> anytime).",
    "Distribute concepts across active platforms according to the content mix ratios.",
    "Assign each concept a content_category aligned with the promotional, educational, or engagement mix.",
    "",
    "Creative diversity requirements:",
    "- Select flexibly across marketing pillars: product discovery, product education, lifestyle, brand awareness, customer experience, engagement, commercial/fleet solutions, seasonal campaigns, community storytelling, and inventory-driven opportunities.",
    "- Do not generate several concepts that communicate essentially the same message (e.g. multiple 'battery is dying / get a check-up' posts).",
    "- Balance positive, aspirational, educational, and problem-solving content across the batch.",
    "- Consider the broader product catalogue (batteries, fluids, accessories, commercial solutions) — not only automotive starter batteries.",
    "- Trends inform strategy; they must not force every concept onto one research theme.",
    "- Vary creative directions (premium studio, minimalist, retail promotion, educational graphic, technical highlight, lifestyle, seasonal, customer awareness, product range).",
    "- Do not place every product in an automotive workshop with a technician.",
    "- Choose production_mode from the marketing objective, trends, and inventory intelligence — no fixed product-to-general-content ratio.",
    "- Use protected_product only when promoting a specific inventory product, SKU, or overstock item that needs authentic packaging photography.",
    "- Lifestyle, brand awareness, educational, seasonal, and engagement concepts may use freeform_generation (Cloudflare) or template_based without requiring a product photograph.",
    "- Preserve overstock / inventory-driven extras when supplied; do not drop approved overstock concepts.",
    "- Do not request premium_reference unless explicitly necessary.",
    "",
    creativeBriefPromptContract(),
    "",
    "Return ONLY a compact valid JSON array with no markdown code fences.",
    "Keep each `concept` crisp and specific (2-4 sentences, ~45-75 words) without repeating visual/layout details already captured in `creative_brief`.",
    '[{ "platform": "Instagram", "concept": "...", "content_type": "Image", "content_category": "promotional", "suggested_time_tag": "midday", "voice_over": null }]',
  ].join("\n");
}

export function buildIdeationDemographicContext(
  profile: VisualAudienceProfile | null
): string {
  if (!profile || profile.demographic === "local") {
    return "Target audience is predominantly local Jamaican. Concepts should reflect Jamaican culture, language patterns, local references, and resonate with a Black Jamaican audience. Patois phrases used sparingly where appropriate for the brand tone.";
  }

  if (profile.demographic === "tourist") {
    return "Target audience is predominantly tourists and international visitors. Concepts should highlight the Caribbean experience, be accessible to international audiences, and avoid heavy local slang.";
  }

  const localPct = profile.local_pct ?? 70;

  if (localPct >= 70) {
    return "Target audience is mixed but majority local Jamaican. Concepts should lead with local cultural relevance while remaining accessible to international visitors.";
  }

  return "Target audience is mixed between locals and international tourists. Balance local authenticity with international accessibility in all concepts.";
}

function buildConceptsUserPrompt(
  trendBrief: TrendBrief,
  rejectionSummary: string,
  extraOverstockCount = 0
): string {
  const totalCount = 7 + Math.max(0, extraOverstockCount);
  const countInstruction =
    extraOverstockCount > 0
      ? `Generate exactly ${totalCount} on-brand post concepts informed by this trend brief (7 regular weekly concepts + ${extraOverstockCount} additional inventory-driven product concepts at indices 8..${totalCount} as specified in the system instructions).`
      : "Generate 7 on-brand post concepts informed by this trend brief.";
  const sections = [
    "Trend brief for this week:",
    renderTrendBriefBullets(trendBrief),
    "",
    trendBrief.raw_text.trim()
      ? `Additional trend context:\n${trendBrief.raw_text.trim()}`
      : "",
    rejectionSummary.trim() ? rejectionSummary.trim() : "",
    "",
    countInstruction,
  ];

  return sections.filter(Boolean).join("\n");
}

export function normalizePlatform(platform: string): string {
  const normalized = platform.trim().toLowerCase();
  switch (normalized) {
    case "instagram":
      return "Instagram";
    case "linkedin":
      return "LinkedIn";
    case "x":
    case "twitter":
      return "X";
    case "facebook":
      return "Facebook";
    default:
      return platform.trim();
  }
}

function normalizeContentType(contentType: string): string {
  return coerceContentTypeForIdeation(contentType);
}

function allowedContentTypesForPrompt(): string {
  const types = ["Image"];
  if (isVideoProductionEnabled()) {
    types.push("Video");
  }
  if (isCarouselProductionEnabled()) {
    types.push("Carousel");
  }
  return types.join(" | ");
}

function normalizeSuggestedTimeTag(value: string | undefined): SuggestedTimeTag {
  const normalized = value?.trim().toLowerCase();

  if (
    normalized === "morning" ||
    normalized === "midday" ||
    normalized === "evening" ||
    normalized === "anytime"
  ) {
    return normalized;
  }

  return "anytime";
}

function normalizeContentCategory(
  contentCategory: string | undefined,
  index: number
): "educational" | "promotional" | "engagement" {
  const normalized = contentCategory?.trim().toLowerCase();

  if (
    normalized === "educational" ||
    normalized === "promotional" ||
    normalized === "engagement"
  ) {
    return normalized;
  }

  const fallback: Array<"educational" | "promotional" | "engagement"> = [
    "educational",
    "promotional",
    "engagement",
    "educational",
    "promotional",
    "engagement",
    "educational",
  ];

  return fallback[index % fallback.length];
}

export type OverstockSlotInput = {
  selectionId: string;
  slotIndex?: number;
  sku: string;
  productName: string;
  sourceRecommendationId: string | null;
  strategy: {
    campaign_angle: string;
    target_audience: string;
    customer_problem: string;
    narrative: string;
  } | null;
  inventorySnapshot: Record<string, unknown> | null;
  promotionId: string | null;
};

export type OverstockIdeationContext = {
  skus: string[];
  productNames: string[];
  postCount: number;
  claimToken?: string | null;
  strategy?: {
    campaign_angle: string;
    target_audience: string;
    customer_problem: string;
    narrative: string;
  } | null;
  sourceRecommendationId?: string | null;
  /** Per-concept multi-selection slot details for durable traceability. */
  slots?: OverstockSlotInput[];
};

function buildOverstockContext(
  overstock: OverstockIdeationContext,
  coordinatedSummaryBySku?: Record<string, string>
): string {
  if (overstock.skus.length === 0 || overstock.postCount < 1) {
    return "";
  }

  const slotList =
    overstock.slots && overstock.slots.length > 0
      ? overstock.slots
      : overstock.skus.map((sku, index) => ({
          selectionId: "",
          sku,
          productName: overstock.productNames[index]?.trim() ?? "",
          sourceRecommendationId: overstock.sourceRecommendationId ?? null,
          strategy: overstock.strategy ?? null,
          inventorySnapshot: null,
          promotionId: null,
        }));

  const lines = slotList.map((slot, index) => {
    const label = slot.productName
      ? `${slot.productName} (SKU ${slot.sku})`
      : `SKU ${slot.sku}`;
    const promo = coordinatedSummaryBySku?.[slot.sku.trim().toUpperCase()];
    const strategyLine = slot.strategy
      ? `\n    Angle: ${slot.strategy.campaign_angle} | Audience: ${slot.strategy.target_audience} | Customer need: ${slot.strategy.customer_problem}\n    Narrative: ${slot.strategy.narrative}`
      : "";
    const promoLine = promo
      ? `\n    Coordinated Approved Promotion (combine into THIS SINGLE concept — do NOT create a second separate promo post): ${promo}`
      : "";
    return `${index + 1}. ${label}${strategyLine}${promoLine}`;
  });

  const total = 7 + overstock.postCount;

  return `

Inventory-driven product spotlights to feature this week -- generate exactly ${overstock.postCount} ADDITIONAL concepts (indices ${8}..${total}, on top of the 7 regular concepts) showcasing these specific products:
${lines.join("\n")}

Customer-facing messaging rules for these ${overstock.postCount} concepts:
- Communicate WHY the customer should buy the product (reliability, performance, problem solved, or coordinated approved promotion) — do NOT announce "we have excess inventory" or "overstock clearance" unless an approved promotion explicitly states it.
- NEVER disclose internal stock quantities, inventory exposure, valuation, or landed cost.
- NEVER invent discounts, selling prices, or promotional conditions beyond the approved promotion details above.
- NEVER claim availability "across all branches" or "islandwide" unless branch-level stock data is explicitly supplied; use accurate wording such as "in stock at Tropical Battery" or "check availability at your nearest branch" (or the exact branch condition of an approved promotion).
- NEVER extrapolate vehicle compatibility claims beyond verified product specifications (e.g. do not add "SUVs", "heavy-duty", or specific makes/models unless explicitly supplied).
- Every photograph listed in the confirmed product library above is ALREADY CONFIRMED for advertising use (ignore any legacy match notes). When a SKU appears in the confirmed product library above, you MUST use content_type "Image", set creative_brief.production_mode to "protected_product", instruct the visual direction to use the authentic confirmed product photograph as the hero, and end the concept with FEATURE_PRODUCT: SKU [exact sku from the list above]. Do not substitute a different SKU. Only fall back to an educational or lifestyle visual direction when the SKU is NOT listed in the confirmed product library above.

IMPORTANT: Return a JSON array with exactly ${total} concepts total (7 regular + ${overstock.postCount} inventory-driven product concepts).`;
}

type CatalogueItem = {
  item_name: string;
  category: string | null;
  price_jmd: number | null;
  description: string | null;
  seasonal: boolean | null;
};

type BusinessHour = {
  day_of_week: number;
  open_time: string | null;
  close_time: string | null;
  closed: boolean | null;
};

async function getCatalogueContext(companyId: string): Promise<string> {
  const supabase = createAdminClient();

  // Tables may exist before they are added to generated Database types.
  const catalogueClient = supabase as ReturnType<typeof createAdminClient> & {
    from(table: "business_catalogue"): {
      select(columns: string): {
        eq(column: string, value: string | boolean): {
          eq(column: string, value: string | boolean): {
            order(column: string): {
              limit(count: number): Promise<{ data: CatalogueItem[] | null }>;
            };
          };
        };
      };
    };
    from(table: "business_hours"): {
      select(columns: string): {
        eq(column: string, value: string): Promise<{ data: BusinessHour[] | null }>;
      };
    };
  };

  const { data: items } = await catalogueClient
    .from("business_catalogue")
    .select("item_name, category, price_jmd, description, seasonal")
    .eq("company_id", companyId)
    .eq("available", true)
    .order("category")
    .limit(20);

  const { data: hours } = await catalogueClient
    .from("business_hours")
    .select("day_of_week, open_time, close_time, closed")
    .eq("company_id", companyId);

  let context = "";

  if (items && items.length > 0) {
    const grouped = items.reduce<Record<string, CatalogueItem[]>>((acc, item) => {
      const cat = item.category ?? "General";
      acc[cat] = acc[cat] ?? [];
      acc[cat].push(item);
      return acc;
    }, {});

    const lines = Object.entries(grouped).map(
      ([cat, catItems]) =>
        `${cat}: ${catItems
          .map(
            (i) =>
              `${i.item_name}${
                i.price_jmd
                  ? ` ($${Number(i.price_jmd).toLocaleString()} JMD)`
                  : ""
              }${i.seasonal ? " [seasonal]" : ""}`
          )
          .join(", ")}`
    );
    context += `\n\nMenu / product catalogue:\n${lines.join("\n")}`;
  }

  if (hours && hours.length > 0) {
    const days = [
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
    ];
    const hourLines = hours
      .sort((a, b) => a.day_of_week - b.day_of_week)
      .map((h) =>
        h.closed
          ? `${days[h.day_of_week]}: closed`
          : `${days[h.day_of_week]}: ${h.open_time} - ${h.close_time}`
      );
    context += `\n\nOpening hours:\n${hourLines.join("\n")}`;
  }

  return context;
}

export async function getProductLibraryContext(companyId: string): Promise<string> {
  const supabase = createAdminClient();
  // Only confirmed, active photographs are eligible for inventory-specific ads.
  const { data: activePhotos } = await supabase
    .from("product_photos")
    .select("id, name, description, sku, role")
    .eq("company_id", companyId)
    .eq("active", true)
    .eq("match_status", "confirmed")
    .not("sku", "is", null)
    .order("role", { ascending: true })
    .order("created_at", { ascending: false });

  let photos = activePhotos ?? [];

  // Controlled UAT: include a test-only SKU allowlist without flipping production active flags.
  try {
    const { isPhase3ControlledUatEnabled } = await import(
      "@/lib/phase3-uat/controlled"
    );
    const {
      PHASE3_CONTROLLED_UAT_PRODUCT_SKUS,
      OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS,
      isOverstockControlledUatEnabled,
    } = await import("@/lib/phase3-uat/product-allowlist");
    if (isPhase3ControlledUatEnabled()) {
      const allowlistedSkus: string[] = [...PHASE3_CONTROLLED_UAT_PRODUCT_SKUS];
      if (isOverstockControlledUatEnabled()) {
        allowlistedSkus.push(...OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS);
      }
      const { data: allowlisted } = await supabase
        .from("product_photos")
        .select("id, name, description, sku, role")
        .eq("company_id", companyId)
        .eq("match_status", "confirmed")
        .in("sku", allowlistedSkus)
        .order("role", { ascending: true });
      const byId = new Map(
        photos.map((photo) => [photo.id, photo] as const)
      );
      for (const photo of allowlisted ?? []) {
        if (!photo.sku) continue;
        byId.set(photo.id, {
          id: photo.id,
          name: photo.name,
          description: photo.description,
          sku: photo.sku,
          role: photo.role,
        });
      }
      photos = Array.from(byId.values());
    }
  } catch {
    // ignore — fall back to active-only library
  }

  if (!photos || photos.length === 0) {
    return "";
  }

  const { sanitizeConfirmedPhotoDescription } = await import(
    "@/lib/products/match-inventory"
  );

  // Inspect recently featured SKUs (last 28 days) so ideation diversifies
  // authentic products across weekly campaigns instead of repeating one SKU.
  const fourWeeksAgo = new Date(
    Date.now() - 28 * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data: recentPosts } = await supabase
    .from("posts")
    .select("featured_product_id, overstock_sku")
    .eq("company_id", companyId)
    .gte("created_at", fourWeeksAgo)
    .limit(100);

  const photoSkuById = new Map(
    photos
      .filter((p) => p.sku)
      .map((p) => [p.id, p.sku!.trim().toUpperCase()] as const)
  );
  const recentSkus = new Set<string>();
  for (const rp of (recentPosts ?? []) as Array<{
    featured_product_id: string | null;
    overstock_sku?: string | null;
  }>) {
    if (rp.overstock_sku && rp.overstock_sku.trim()) {
      recentSkus.add(rp.overstock_sku.trim().toUpperCase());
    }
    if (rp.featured_product_id) {
      const s = photoSkuById.get(rp.featured_product_id);
      if (s) recentSkus.add(s);
    }
  }

  const uniqueSkus = Array.from(
    new Set(
      photos
        .map((p) => p.sku?.trim().toUpperCase())
        .filter((s): s is string => Boolean(s))
    )
  );
  const targetRegularProductCount = uniqueSkus.length >= 2 ? 2 : 1;

  const lines = photos.map((photo) => {
    const skuPart = photo.sku ? `SKU ${photo.sku}` : "SKU unknown";
    const rolePart = photo.role === "primary" ? " [primary]" : "";
    const recentTag =
      photo.sku && recentSkus.has(photo.sku.trim().toUpperCase())
        ? " [recently featured — prefer other SKUs first]"
        : "";
    const cleanDesc = sanitizeConfirmedPhotoDescription(photo.description);
    const desc = cleanDesc ? `: ${cleanDesc}` : "";
    return `- ${skuPart} | "${photo.name}" [CONFIRMED PHOTOGRAPH]${rolePart}${recentTag}${desc}`;
  });

  const diversificationNote =
    recentSkus.size > 0
      ? `\nDiversification: Prefer confirmed SKUs NOT tagged [recently featured] so campaigns rotate across the product catalogue rather than repeating the same SKU.`
      : "";

  return `

Available confirmed active product photographs (authoritative inventory-linked references):
${lines.join("\n")}

Authentic product marketing requirements for the 7 regular weekly concepts (independent of overstock and special promotions):
- Target AT LEAST ${targetRegularProductCount} of the 7 regular weekly concepts as authentic product-focused Image advertisements featuring distinct confirmed SKUs from the list above.
- For each authentic product-focused concept: set content_type to "Image", set creative_brief.production_mode to "protected_product", set creative_brief.featured_product_sku to the exact SKU, and end the concept with:
  FEATURE_PRODUCT: SKU [exact sku]
- Do NOT fabricate product photographs, specifications, warranty terms, prices, discounts, or branch availability.
- Do NOT invent SKUs or reference unmatched/ambiguous/inactive items not in the list above.
- Do NOT add FEATURE_PRODUCT to lifestyle, atmosphere, educational, or general brand concepts.${diversificationNote}`;
}

const VOICE_OVER_INSTRUCTIONS = `

For every VIDEO concept, set the \`voice_over\` field to either:
- a short script string (max 15 words, conversational, brand voice), OR
- null (only for pure atmosphere/mood pieces where music-only is stronger).

Use a voiceover script for AT LEAST 50% of video concepts. Use it when:
- The concept features a specific product or menu item
- The concept is promotional (Father's Day, special offer, new item)
- A human voice would add warmth or urgency
- The concept has a clear message to deliver

Use voice_over: null only when:
- Pure atmosphere or cinematic mood piece
- Behind-the-scenes with no clear message
- Music-only would be more powerful

Examples of strong voice_over values:
- "Fresh bowls built right. Your way. Every single time."
- "Father's Day brunch. Sunday. Nine till three. Come through."
- "This is your new office. Free WiFi. Good food. Open late."`;

async function getUpcomingHolidaysContext(
  companyId: string,
  demographic: string
): Promise<string> {
  const supabase = createAdminClient();

  const { data: allHolidays } = await supabase
    .from("holidays")
    .select("*")
    .eq("active", true);

  if (!allHolidays || allHolidays.length === 0) {
    return "";
  }

  const { data: companyOverrides } = await supabase
    .from("company_holidays")
    .select("enabled, holiday_id, custom_name")
    .eq("company_id", companyId);

  const disabledIds = new Set(
    companyOverrides
      ?.filter((entry) => !entry.enabled)
      .map((entry) => entry.holiday_id) ?? []
  );

  const customNames = new Map(
    companyOverrides
      ?.filter((entry) => entry.custom_name)
      .map((entry) => [entry.holiday_id, entry.custom_name as string]) ?? []
  );

  const upcoming = getRelevantHolidays(
    allHolidays.filter((holiday) => !disabledIds.has(holiday.id)),
    demographic,
    21
  );

  if (upcoming.length === 0) {
    return "";
  }

  const lines = upcoming.map((holiday) => {
    const name = customNames.get(holiday.id) ?? holiday.name;
    const dateStr = holiday.resolved_date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    return `- ${name} (${dateStr})${holiday.description ? `: ${holiday.description}` : ""}`;
  });

  return `

Upcoming occasions in the next 3 weeks -- consider incorporating these naturally into relevant concepts:
${lines.join("\n")}

Do not force every concept to mention an occasion. Only reference an occasion when it genuinely fits the brand and concept. Aim for 1-2 occasion-themed concepts per week when occasions exist.`;
}

function parseFeaturedProductFromConcept(rawConcept: string): {
  cleanConcept: string;
  featuredProductRef: string | null;
} {
  const productMatch = rawConcept.match(/FEATURE_PRODUCT:\s*(.+)/i);
  const featuredProductRef = productMatch?.[1]?.trim() ?? null;
  const cleanConcept = rawConcept.replace(/FEATURE_PRODUCT:.+/i, "").trim();

  return { cleanConcept, featuredProductRef };
}

function parseConceptForInsert(rawConcept: string): {
  cleanConcept: string;
  featuredProductRef: string | null;
} {
  const { cleanConcept: afterProduct, featuredProductRef } =
    parseFeaturedProductFromConcept(rawConcept);
  const cleanConcept = afterProduct.replace(/VOICE_OVER:.+/i, "").trim();

  return { cleanConcept, featuredProductRef };
}

function extractSkuFromFeaturedRef(ref: string): string | null {
  const skuPrefixed = ref.match(/^SKU\s+([A-Za-z0-9._/-]+)$/i);
  if (skuPrefixed?.[1]) {
    return skuPrefixed[1].trim();
  }
  const parenthetical = ref.match(/\(\s*SKU\s+([^)]+)\)/i);
  if (parenthetical?.[1]) {
    return parenthetical[1].trim();
  }
  return null;
}

type FeaturedResolveResult = {
  id: string | null;
  warning: string | null;
};

/**
 * Resolve FEATURE_PRODUCT to a confirmed active photograph.
 * Prefer authoritative SKU. Never auto-confirm unmatched/ambiguous rows.
 */
async function resolveFeaturedProductId(
  companyId: string,
  featuredProductRef: string | null,
  options?: { preferredSkus?: string[]; isOverstockExtra?: boolean }
): Promise<FeaturedResolveResult> {
  if (!featuredProductRef) {
    if (options?.isOverstockExtra && options.preferredSkus?.length) {
      return {
        id: null,
        warning: `[PRODUCT_RESOLVE_WARNING: Overstock concept did not declare FEATURE_PRODUCT for intended SKU(s) ${options.preferredSkus.join(", ")}. No inventory photograph will be used.]`,
      };
    }
    return { id: null, warning: null };
  }

  const supabase = createAdminClient();
  const skuFromRef = extractSkuFromFeaturedRef(featuredProductRef);
  const preferred = options?.preferredSkus ?? [];

  if (skuFromRef && preferred.length > 0 && !preferred.includes(skuFromRef)) {
    return {
      id: null,
      warning: `[PRODUCT_RESOLVE_WARNING: Intended FEATURE_PRODUCT SKU ${skuFromRef} is not in the approved overstock SKU set (${preferred.join(", ")}). No substitution applied.]`,
    };
  }

  const skuCandidates = [
    ...(skuFromRef ? [skuFromRef] : []),
    ...preferred,
  ].filter((value, index, arr) => arr.indexOf(value) === index);

  let controlledUat = false;
  try {
    const { isPhase3ControlledUatEnabled } = await import(
      "@/lib/phase3-uat/controlled"
    );
    controlledUat = isPhase3ControlledUatEnabled();
  } catch {
    controlledUat = false;
  }
  const { isPhase3ControlledUatAllowlistedSku } = await import(
    "@/lib/phase3-uat/product-allowlist"
  );

  for (const sku of skuCandidates) {
    let query = supabase
      .from("product_photos")
      .select("id, role, match_status, active, sku")
      .eq("company_id", companyId)
      .eq("sku", sku)
      .eq("match_status", "confirmed")
      .order("role", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(5);

    // Production path still requires active. Controlled UAT may resolve allowlisted SKUs while inactive.
    if (
      !(
        controlledUat && isPhase3ControlledUatAllowlistedSku(sku)
      )
    ) {
      query = query.eq("active", true);
    }

    const { data: bySku } = await query;

    const primary =
      bySku?.find((row) => row.role === "primary") ?? bySku?.[0] ?? null;
    if (primary) {
      return { id: primary.id, warning: null };
    }
  }

  if (!skuFromRef) {
    const { data: byName } = await supabase
      .from("product_photos")
      .select("id, role")
      .eq("company_id", companyId)
      .eq("active", true)
      .eq("match_status", "confirmed")
      .ilike("name", featuredProductRef)
      .order("role", { ascending: true })
      .limit(5);

    const primary =
      byName?.find((row) => row.role === "primary") ?? byName?.[0] ?? null;
    if (primary) {
      return { id: primary.id, warning: null };
    }
  }

  return {
    id: null,
    warning: `[PRODUCT_RESOLVE_WARNING: Intended product "${featuredProductRef}" could not be reliably resolved to a confirmed active product photograph. No reference image will be used; no substitute product was selected.]`,
  };
}

export const IDEATION_BASE_MAX_TOKENS = 6144;
export const IDEATION_EXTRA_CONCEPT_TOKENS = 1024;
export const IDEATION_MAX_TOKENS_CAP = 8192;

/**
 * Compute a consistent, bounded output token allowance for concept ideation
 * across both Production and UAT. Seven concepts + structured creative_brief
 * objects require ~3,500-4,500 output tokens; each additional overstock
 * concept adds ~500-650 tokens. Capped at 8,192 to stay well within spend
 * safeguards while preventing mid-JSON truncation.
 */
export function computeIdeationMaxTokens(expectedConceptCount: number): number {
  const extraConcepts = Math.max(0, expectedConceptCount - 7);
  return Math.min(
    IDEATION_MAX_TOKENS_CAP,
    IDEATION_BASE_MAX_TOKENS + extraConcepts * IDEATION_EXTRA_CONCEPT_TOKENS
  );
}

export const SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME = "submit_campaign_concepts";

export const SUBMIT_CAMPAIGN_CONCEPTS_TOOL = {
  name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
  description:
    "Submit the complete weekly campaign post concepts as structured JSON.",
  input_schema: {
    type: "object" as const,
    properties: {
      concepts: {
        type: "array" as const,
        description:
          "Ordered array of all requested post concepts (7 regular concepts followed by any requested inventory-driven product concepts).",
        items: {
          type: "object" as const,
          properties: {
            platform: { type: "string" as const },
            concept: { type: "string" as const },
            content_type: { type: "string" as const },
            content_category: {
              type: "string" as const,
              enum: ["educational", "promotional", "engagement"],
            },
            suggested_time_tag: {
              type: "string" as const,
              enum: ["morning", "midday", "evening", "anytime"],
            },
            voice_over: {
              type: ["string", "null"] as const,
            },
            creative_brief: {
              type: "object" as const,
              additionalProperties: true,
            },
          },
          required: [
            "platform",
            "concept",
            "content_type",
            "content_category",
            "suggested_time_tag",
            "voice_over",
          ],
        },
      },
    },
    required: ["concepts"],
  },
};

export async function generateConcepts(
  companyId: string,
  runId: string,
  trendBrief: TrendBrief,
  weekStart: string,
  overstock?: OverstockIdeationContext | null,
  options?: {
    /** Controlled UAT retry after a failed parse — uses claude_retry budget, not ideation. */
    budgetKey?: "ideation" | "claude_retry";
    /**
     * Complete persisted raw_text from an earlier `stop_reason: "end_turn"`
     * attempt that failed only on JSON escaping. When it parses cleanly into
     * the exact expected concept count, we reuse it with zero paid API calls.
     */
    recoveredRawText?: string | null;
  }
): Promise<ConceptResult[]> {
  const brand = await fetchBrandConfig(companyId);
  const rejectionSummary = await getRecentRejectionSummary(companyId);
  const {
    buildCoordinatedPromotionsPromptSection,
    coordinatePromotionsWithOverstock,
  } = await import("@/lib/promotions/coordination");
  const { loadCompanyPromotions } = await import("@/lib/promotions/server");
  const isUatScope = weekStart >= "2099-01-01";
  const companyPromotions = await loadCompanyPromotions(companyId, {
    includeUat: isUatScope,
  });
  const hasOverstock =
    !!overstock && overstock.skus.length > 0 && overstock.postCount > 0;
  const promoCoordination = coordinatePromotionsWithOverstock({
    promotions: companyPromotions,
    overstockSkus: hasOverstock ? overstock.skus : [],
    referenceDateIso: weekStart,
    allowLegacyActive: true,
  });
  const coordinatedSummaryBySku: Record<string, string> = {};
  for (const [skuKey, coord] of Object.entries(promoCoordination.coordinatedBySku)) {
    coordinatedSummaryBySku[skuKey] = coord.summary;
  }
  const promotionsContext = buildCoordinatedPromotionsPromptSection({
    generalPromotions: promoCoordination.generalPromotions,
    otherProductPromotions: promoCoordination.otherProductPromotions,
    coordinatedOverstockPromos: Object.values(promoCoordination.coordinatedBySku),
  });
  const catalogueContext = await getCatalogueContext(companyId);
  const productLibraryContext = await getProductLibraryContext(companyId);
  const profile = parseVisualAudienceProfile(brand.visual_audience_profile);
  const demographicContext = buildIdeationDemographicContext(profile);
  const demographic = profile?.demographic ?? "local";
  const holidaysContext = await getUpcomingHolidaysContext(
    companyId,
    demographic
  );
  const overstockContext = hasOverstock
    ? buildOverstockContext(overstock, coordinatedSummaryBySku)
    : "";
  const expectedConceptCount = 7 + (hasOverstock ? overstock.postCount : 0);

  let systemPrompt =
    buildConceptsSystemPrompt(brand) +
    `\n\nAudience demographic context:\n${demographicContext}` +
    promotionsContext +
    catalogueContext;
  console.log("[ideation] product library context:", productLibraryContext);
  systemPrompt += productLibraryContext;
  console.log("[ideation] holidays context:", holidaysContext);
  systemPrompt += holidaysContext;
  if (overstockContext) {
    console.log("[ideation] overstock context:", overstockContext);
    systemPrompt += overstockContext;
  }
  systemPrompt += VOICE_OVER_INSTRUCTIONS;

  let parsed: RawConceptResult[] | null = null;

  // Zero-cost recovery path: if a prior attempt finished cleanly (`end_turn`)
  // and failed only due to a JSON escaping glitch, recover all complete
  // concepts deterministically without initiating another paid Claude call.
  if (options?.recoveredRawText && options.recoveredRawText.trim().length > 0) {
    try {
      const recovered = parseJsonFromResponse<RawConceptResult[]>(
        options.recoveredRawText
      );
      if (
        Array.isArray(recovered) &&
        recovered.length === expectedConceptCount
      ) {
        console.log(
          `[ideation] Recovered ${recovered.length}/${expectedConceptCount} complete concepts from persisted end_turn response for run ${runId} (0 paid API calls).`
        );
        parsed = recovered;
      }
    } catch {
      // Fall through to normal operator-authorized Claude call.
    }
  }

  if (!parsed) {
    const anthropic = getAnthropicClient();
    const { isPhase3ControlledUatEnabled } = await import(
      "@/lib/phase3-uat/controlled"
    );
    const controlledUat = isPhase3ControlledUatEnabled();
    const budgetKey = options?.budgetKey ?? "ideation";
    if (controlledUat) {
      const { consumePhase3ControlledBudget, assertPhase3ClaudeCeiling } =
        await import("@/lib/phase3-uat/spend");
      consumePhase3ControlledBudget(
        budgetKey,
        budgetKey === "claude_retry"
          ? "Phase 3 controlled UAT ideation retry"
          : "Phase 3 controlled UAT ideation"
      );
      // Conservative pre-check before the paid call (~$0.25 room required).
      assertPhase3ClaudeCeiling(0.25, "Phase 3 controlled UAT ideation");
    }

    const maxTokens = computeIdeationMaxTokens(expectedConceptCount);

    // Use Anthropic structured tool_use so the API enforces valid JSON escaping
    // and structure (eliminating unescaped-quote and markdown-fence parse failures).
    const response = await anthropic.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: maxTokens,
      system: systemPrompt,
      tools: [SUBMIT_CAMPAIGN_CONCEPTS_TOOL],
      tool_choice: {
        type: "tool",
        name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
      },
      messages: [
        {
          role: "user",
          content: buildConceptsUserPrompt(
            trendBrief,
            rejectionSummary,
            hasOverstock ? overstock.postCount : 0
          ),
        },
      ],
    });

    if (response.usage) {
      const estimatedCostUsd = estimateClaudeCost(
        response.usage.input_tokens,
        response.usage.output_tokens
      );
      await logCostEvent({
        companyId,
        runId,
        provider: "claude",
        model: CLAUDE_MODEL,
        stepName:
          budgetKey === "claude_retry" ? "ideation_retry" : "ideation",
        estimatedCostUsd,
      });
      if (controlledUat) {
        const { recordPhase3ClaudeUsage } = await import(
          "@/lib/phase3-uat/spend"
        );
        recordPhase3ClaudeUsage({
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
          label:
            budgetKey === "claude_retry"
              ? "Phase 3 controlled UAT ideation retry"
              : "Phase 3 controlled UAT ideation",
        });
      }
    }

    const toolInput = getAnthropicToolInput(
      response.content as Array<{
        type: string;
        name?: string;
        input?: unknown;
      }>,
      SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME
    );
    const textFallback = getAnthropicTextBlocks(
      response.content as Array<{ type: string; text?: string }>
    );
    const rawText = toolInput
      ? JSON.stringify(toolInput)
      : textFallback;

    let rawArtifactPath: string | null = null;
    if (controlledUat) {
      const { savePhase3RawArtifact } = await import(
        "@/lib/phase3-uat/artifacts"
      );
      rawArtifactPath = savePhase3RawArtifact({
        stage: "ideation",
        payload: {
          id: response.id,
          stop_reason: response.stop_reason,
          usage: response.usage,
          content: response.content,
          text: rawText,
        },
        meta: {
          companyId,
          runId,
          budgetKey,
          model: CLAUDE_MODEL,
          maxTokens,
        },
      });
    }

    const claudeMeta = {
      model: CLAUDE_MODEL,
      stop_reason: response.stop_reason ?? null,
      max_tokens: maxTokens,
      input_tokens: response.usage?.input_tokens ?? null,
      output_tokens: response.usage?.output_tokens ?? null,
    };

    if (response.stop_reason === "max_tokens") {
      throw Object.assign(
        new Error(
          `Model JSON appears truncated (stop_reason=max_tokens at ${response.usage?.output_tokens ?? maxTokens}/${maxTokens} output tokens); refusing incomplete marketing data.`
        ),
        {
          rawArtifactPath,
          rawTextPreview: rawText.slice(0, 2000),
          rawText,
          claudeMeta,
        }
      );
    }

    if (
      toolInput &&
      typeof toolInput === "object" &&
      Array.isArray((toolInput as { concepts?: unknown }).concepts)
    ) {
      parsed = (toolInput as { concepts: RawConceptResult[] }).concepts;
    } else {
      if (!textFallback) {
        throw Object.assign(new Error("Claude returned an empty response."), {
          rawArtifactPath,
          rawTextPreview: "",
          rawText: "",
          claudeMeta,
        });
      }
      try {
        parsed = parseJsonFromResponse<RawConceptResult[]>(textFallback);
      } catch (parseError) {
        const enriched = Object.assign(
          parseError instanceof Error
            ? parseError
            : new Error(String(parseError)),
          {
            rawArtifactPath,
            rawTextPreview: textFallback.slice(0, 2000),
            rawText: textFallback,
            claudeMeta,
          }
        );
        throw enriched;
      }
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Claude response was not a valid concept array.");
  }

  const concepts = parsed.map((item, index) => ({
    platform: normalizePlatform(item.platform),
    concept: item.concept.trim(),
    content_type: normalizeContentType(item.content_type),
    content_category: normalizeContentCategory(item.content_category, index),
    suggested_time_tag: normalizeSuggestedTimeTag(item.suggested_time_tag),
    voice_over: item.voice_over ?? null,
    creative_brief: parseCreativeBrief(item.creative_brief),
  }));

  if (concepts.length !== expectedConceptCount) {
    throw new Error(
      `Expected ${expectedConceptCount} concepts from Claude, received ${concepts.length}.`
    );
  }

  const supabase = createAdminClient();

  // Prompt contracts: first 7 = regular concepts; last postCount = overstock extras.
  const overstockExtraStartIndex = hasOverstock ? 7 : concepts.length;
  const sourceRecommendationId = hasOverstock
    ? (overstock.sourceRecommendationId ?? null)
    : null;
  const overstockSlots = hasOverstock ? (overstock.slots ?? []) : [];

  const postsToInsert = await Promise.all(
    concepts.map(async (item, index) => {
      const { cleanConcept, featuredProductRef } = parseConceptForInsert(
        item.concept
      );
      const isOverstockExtra = index >= overstockExtraStartIndex;
      const slotIndex = isOverstockExtra ? index - overstockExtraStartIndex : -1;
      const referencedSku = featuredProductRef
        ? extractSkuFromFeaturedRef(featuredProductRef)
        : null;
      const matchedSlotBySku =
        isOverstockExtra && referencedSku
          ? overstockSlots.find(
              (s) => s.sku.trim().toUpperCase() === referencedSku.trim().toUpperCase()
            ) ?? null
          : null;
      const slot =
        matchedSlotBySku ??
        (slotIndex >= 0
          ? (overstockSlots[slotIndex] ?? overstockSlots[0] ?? null)
          : null);
      const slotSku = slot?.sku ?? (isOverstockExtra ? (overstock?.skus[slotIndex] ?? overstock?.skus[0] ?? null) : null);
      const coordinatedPromo = slotSku
        ? promoCoordination.coordinatedBySku[slotSku.trim().toUpperCase()]?.promotion ?? null
        : null;

      const { id: featuredProductId, warning: resolveWarning } =
        await resolveFeaturedProductId(companyId, featuredProductRef, {
          preferredSkus: slotSku
            ? [slotSku]
            : isOverstockExtra
              ? overstock?.skus
              : undefined,
          isOverstockExtra,
        });
      const voiceOverScript =
        typeof item.voice_over === "string" &&
        item.voice_over.trim() !== "" &&
        item.voice_over.trim().toLowerCase() !== "none"
          ? item.voice_over.trim()
          : null;

      const overstockRecommendationId =
        isOverstockExtra
          ? (slot?.sourceRecommendationId ?? sourceRecommendationId)
          : null;

      if (resolveWarning) {
        console.warn(
          `[ideation] product resolve warning for concept ${index + 1}: ${resolveWarning}`
        );
      }

      // Never append raw technical [PRODUCT_RESOLVE_WARNING: ...] markers to
      // customer-facing concept copy; readiness is surfaced via structured UI
      // checks and Gate 1 / visual production enforcement.
      let brief: CreativeBrief | null = item.creative_brief;
      if (!featuredProductId && brief) {
        // Prevent mismatch: never persist `protected_product` without a linked
        // confirmed active photograph, while preserving featured_product_sku
        // so the operator can link the photo later without regenerating ideas.
        const preservedSku =
          slotSku ?? brief.featured_product_sku ?? referencedSku ?? undefined;
        brief = {
          ...brief,
          ...(preservedSku ? { featured_product_sku: preservedSku } : {}),
          ...(brief.production_mode === "protected_product"
            ? { production_mode: undefined }
            : {}),
        };
      } else if (featuredProductId && brief && slotSku && !brief.featured_product_sku) {
        brief = { ...brief, featured_product_sku: slotSku };
      }

      let conceptFinal = cleanConcept;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const controlled = require("@/lib/phase3-uat/controlled") as {
          isPhase3ControlledUatEnabled: () => boolean;
          phase3ControlledUatMarker: () => string;
        };
        if (controlled.isPhase3ControlledUatEnabled()) {
          const marker = controlled.phase3ControlledUatMarker();
          if (!conceptFinal.includes(marker)) {
            conceptFinal = `${marker} ${conceptFinal}`.trim();
          }
        }
      } catch {
        // ignore
      }
      const resolvedProductionMode =
        brief?.production_mode === "protected_product" && !featuredProductId
          ? null
          : (brief?.production_mode ?? null);
      return {
        company_id: companyId,
        run_id: runId,
        platform: item.platform,
        content_type: item.content_type,
        content_category: item.content_category,
        concept: conceptFinal,
        featured_product_id: featuredProductId,
        voice_over_script: voiceOverScript,
        suggested_time_tag: item.suggested_time_tag,
        gate1_status: "pending",
        gate2_status: "pending",
        pipeline_stage: "ideation",
        hashtags: [] as string[],
        overstock_recommendation_id: overstockRecommendationId,
        ...(isOverstockExtra
          ? {
              overstock_selection_id: slot?.selectionId || null,
              overstock_sku: slotSku,
              overstock_slot_index: slot?.slotIndex ?? Math.max(0, index - 7),
              overstock_inventory_snapshot: (slot?.inventorySnapshot ?? null) as Json | null,
              overstock_strategy: ((slot?.strategy ?? overstock?.strategy) ?? null) as Json | null,
              promotion_id: slot?.promotionId ?? coordinatedPromo?.id ?? null,
              advertised_price:
                coordinatedPromo?.approved_selling_price != null
                  ? Number(coordinatedPromo.approved_selling_price)
                  : null,
            }
          : {}),
        ...(brief
          ? {
              creative_brief: brief,
              production_mode: resolvedProductionMode,
              creative_style: brief.creative_style ?? null,
              aspect_ratio: brief.aspect_ratio ?? null,
            }
          : {}),
      };
    })
  );

  // Application-level authentic product marketing enforcement (independent of
  // overstock/promotions): when confirmed active product photos are available,
  // verify that the 7 regular weekly concepts include at least min(2, eligible)
  // distinct authentic product-focused Image ads. Never relies solely on prompt text.
  const {
    AuthenticProductMixValidationError,
    pickRegularSlotsForProductReplacement,
    selectEligibleAuthenticProductCandidates,
    validateRegularAuthenticProductMix,
  } = await import("@/lib/products/authentic-product-enforcement");

  const { data: confirmedActivePhotos } = await supabase
    .from("product_photos")
    .select("id, name, description, sku, role, active, match_status")
    .eq("company_id", companyId)
    .eq("active", true)
    .eq("match_status", "confirmed")
    .not("sku", "is", null);

  const activePhotoList = (confirmedActivePhotos ?? []) as Array<{
    id: string;
    name: string;
    description: string | null;
    sku: string | null;
    role: string | null;
    active: boolean;
    match_status: string;
  }>;

  if (activePhotoList.length > 0) {
    const fourWeeksAgo = new Date(
      Date.now() - 28 * 24 * 60 * 60 * 1000
    ).toISOString();
    const { data: recentPostsForMix } = await supabase
      .from("posts")
      .select("featured_product_id, overstock_sku")
      .eq("company_id", companyId)
      .gte("created_at", fourWeeksAgo)
      .limit(100);

    const confirmedActivePhotoSkuById = new Map<string, string>();
    for (const p of activePhotoList) {
      if (p.sku && p.sku.trim()) {
        confirmedActivePhotoSkuById.set(p.id, p.sku.trim().toUpperCase());
      }
    }

    const recentSkusForMix = new Set<string>();
    for (const rp of (recentPostsForMix ?? []) as Array<{
      featured_product_id: string | null;
      overstock_sku?: string | null;
    }>) {
      if (rp.overstock_sku && rp.overstock_sku.trim()) {
        recentSkusForMix.add(rp.overstock_sku.trim().toUpperCase());
      }
      if (rp.featured_product_id) {
        const s = confirmedActivePhotoSkuById.get(rp.featured_product_id);
        if (s) recentSkusForMix.add(s);
      }
    }

    const overstockSkuExclusions = new Set(
      (overstock?.skus ?? []).map((s) => s.trim().toUpperCase())
    );
    const eligibleCandidates = selectEligibleAuthenticProductCandidates({
      photos: activePhotoList,
      recentSkus: recentSkusForMix,
      excludeSkus: overstockSkuExclusions,
    });

    const regularLimit = Math.min(7, overstockExtraStartIndex);
    const toValidationRows = () =>
      postsToInsert.slice(0, regularLimit).map((row, index) => ({
        index,
        content_type: String(row.content_type ?? "Image"),
        content_category: String(row.content_category ?? "promotional"),
        featured_product_id: (row.featured_product_id as string | null) ?? null,
        production_mode:
          (row as { production_mode?: string | null }).production_mode ?? null,
        creative_brief:
          ((row as { creative_brief?: unknown }).creative_brief as
            | {
                production_mode?: string | null;
                featured_product_sku?: string | null;
              }
            | null
            | undefined) ?? null,
      }));

    let mixValidation = validateRegularAuthenticProductMix({
      regularPosts: toValidationRows(),
      eligibleCandidates,
      confirmedActivePhotoSkuById,
    });

    if (!mixValidation.ok && mixValidation.suggestedNextCandidates.length > 0) {
      console.warn(
        `[ideation] Regular authentic product mix below target (${mixValidation.actualCount}/${mixValidation.targetCount}); running targeted corrective pass for ${mixValidation.suggestedNextCandidates.map((c) => c.sku).join(", ")}.`
      );
      const replaceIndices = pickRegularSlotsForProductReplacement({
        regularPosts: toValidationRows(),
        validProductIndices: mixValidation.validIndices,
        count: mixValidation.suggestedNextCandidates.length,
      });

      const targetLines = mixValidation.suggestedNextCandidates
        .map(
          (c, i) =>
            `${i + 1}. SKU ${c.sku} — ${c.name}${c.description ? ` (${c.description.slice(0, 140)})` : ""}`
        )
        .join("\n");

      const repairResponse = await getAnthropicClient().messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 2400,
        system: [
          buildConceptsSystemPrompt(brand),
          `\nAudience demographic context:\n${demographicContext}`,
          promotionsContext,
          productLibraryContext,
          `\nCorrective product-concept instructions:
- Generate EXACTLY ${mixValidation.suggestedNextCandidates.length} authentic product-focused Image concept(s) for the exact confirmed SKU(s) listed below.
- For each concept: set content_type to "Image", set creative_brief.production_mode to "protected_product", set creative_brief.featured_product_sku to the exact SKU, and end concept with FEATURE_PRODUCT: SKU <EXACT_SKU>.
- Never fabricate specifications, prices, or availability.`,
        ]
          .filter(Boolean)
          .join("\n"),
        tools: [SUBMIT_CAMPAIGN_CONCEPTS_TOOL],
        tool_choice: {
          type: "tool",
          name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
        },
        messages: [
          {
            role: "user",
            content: `Weekly trend brief:\n${renderTrendBriefBullets(trendBrief)}\n\nRequired confirmed product SKU(s) to spotlight (1 concept per SKU):\n${targetLines}`,
          },
        ],
      });

      if (repairResponse.usage) {
        await logCostEvent({
          companyId,
          runId,
          provider: "claude",
          model: CLAUDE_MODEL,
          stepName: "ideation_product_mix_enforcement",
          estimatedCostUsd: estimateClaudeCost(
            repairResponse.usage.input_tokens,
            repairResponse.usage.output_tokens
          ),
        });
      }

      const repairToolInput = getAnthropicToolInput(
        repairResponse.content as Array<{
          type: string;
          name?: string;
          input?: unknown;
        }>,
        SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME
      );
      const repairItems =
        repairToolInput &&
        typeof repairToolInput === "object" &&
        Array.isArray((repairToolInput as { concepts?: unknown }).concepts)
          ? ((repairToolInput as { concepts: RawConceptResult[] }).concepts)
          : [];

      for (let i = 0; i < replaceIndices.length; i += 1) {
        const slotIdx = replaceIndices[i];
        const candidate = mixValidation.suggestedNextCandidates[i];
        const rawRepair = repairItems[i];
        if (!candidate || !rawRepair) continue;

        const { cleanConcept } = parseConceptForInsert(rawRepair.concept.trim());
        const repairBrief: CreativeBrief = {
          ...(parseCreativeBrief(rawRepair.creative_brief) ?? {
            production_mode: "protected_product",
            creative_style: "premium_studio",
            aspect_ratio: "4:5",
            headline: candidate.name,
            supporting_text: "",
            cta_text: "Shop Now",
            visual_direction: `Authentic product showcase featuring ${candidate.name} (SKU ${candidate.sku}).`,
            featured_product_sku: candidate.sku,
          }),
          production_mode: "protected_product",
          featured_product_sku: candidate.sku,
        };

        const existingRow = postsToInsert[slotIdx];
        postsToInsert[slotIdx] = {
          ...existingRow,
          platform: normalizePlatform(rawRepair.platform),
          content_type: "Image",
          content_category: normalizeContentCategory(
            rawRepair.content_category,
            slotIdx
          ),
          concept: cleanConcept,
          featured_product_id: candidate.photoId,
          voice_over_script: null,
          suggested_time_tag: normalizeSuggestedTimeTag(
            rawRepair.suggested_time_tag
          ),
          creative_brief: repairBrief,
          production_mode: "protected_product",
          creative_style: repairBrief.creative_style ?? "premium_studio",
          aspect_ratio: repairBrief.aspect_ratio ?? "4:5",
        };
      }

      mixValidation = validateRegularAuthenticProductMix({
        regularPosts: toValidationRows(),
        eligibleCandidates,
        confirmedActivePhotoSkuById,
      });
    }

    if (!mixValidation.ok) {
      throw new AuthenticProductMixValidationError(mixValidation);
    }
  }

  // Primary path: single-transaction atomic persistence + DB-level claim-token verification
  // + selection consumption (eliminates TOCTOU race between token check and insert).
  const { persistRunConceptsAndConsumeOverstock, verifyOverstockClaimToken } =
    await import("@/lib/overstock/queue");
  const atomicResult = await persistRunConceptsAndConsumeOverstock({
    companyId,
    runId,
    claimToken: hasOverstock ? overstock?.claimToken ?? null : null,
    posts: postsToInsert as Array<Record<string, unknown>>,
  });

  let insertError: { message: string } | null = null;

  if (!atomicResult.usedAtomicRpc) {
    // Pre-migration fallback ONLY when hardened RPC is not yet deployed:
    if (hasOverstock && overstock?.claimToken && overstock.slots?.length) {
      const uniqueSelIds = Array.from(
        new Set(overstock.slots.map((s) => s.selectionId).filter(Boolean))
      );
      const claimCheck = await verifyOverstockClaimToken({
        companyId,
        runId,
        claimToken: overstock.claimToken,
        selectionIds: uniqueSelIds,
      });
      if (!claimCheck.valid) {
        throw new Error(
          `Refusing to persist concepts after losing overstock claim ownership: ${claimCheck.reason}`
        );
      }
    }

    ({ error: insertError } = await supabase.from("posts").insert(postsToInsert));

    if (
      insertError &&
      /overstock_selection_id|overstock_sku|overstock_slot_index|overstock_inventory_snapshot|overstock_strategy|promotion_id|advertised_price/i.test(
        insertError.message
      )
    ) {
      // Pre-migration fallback: keep Phase 2 columns, omit closeout additive columns
      const phase2Rows = postsToInsert.map((row) => {
        const {
          overstock_selection_id: _a,
          overstock_sku: _b,
          overstock_slot_index: _s,
          overstock_inventory_snapshot: _c,
          overstock_strategy: _d,
          promotion_id: _e,
          advertised_price: _f,
          ...rest
        } = row as Record<string, unknown>;
        void _a; void _b; void _s; void _c; void _d; void _e; void _f;
        return rest;
      });
      ({ error: insertError } = await supabase.from("posts").insert(phase2Rows as never));
    }
  }

  if (
    insertError &&
    /creative_brief|production_mode|creative_style|aspect_ratio/i.test(
      insertError.message
    )
  ) {
    const legacyRows = postsToInsert.map((row) => ({
      company_id: row.company_id,
      run_id: row.run_id,
      platform: row.platform,
      content_type: row.content_type,
      content_category: row.content_category,
      concept: row.concept,
      featured_product_id: row.featured_product_id,
      voice_over_script: row.voice_over_script,
      suggested_time_tag: row.suggested_time_tag,
      gate1_status: row.gate1_status,
      gate2_status: row.gate2_status,
      pipeline_stage: row.pipeline_stage,
      hashtags: row.hashtags,
      overstock_recommendation_id: row.overstock_recommendation_id,
    }));
    ({ error: insertError } = await supabase.from("posts").insert(legacyRows));
  }

  if (insertError) {
    throw new Error(`Failed to insert concepts: ${insertError.message}`);
  }

  return concepts.map((item) => {
    const { cleanConcept } = parseConceptForInsert(item.concept);
    return {
      ...item,
      concept: cleanConcept,
    };
  });
}

/**
 * Generate a single additional overstock concept for an ALREADY-GENERATED
 * active campaign run — reusing its persisted trend_brief, brand config,
 * coordinated promotions, and product library without touching existing
 * concepts, repeating trend research, or disrupting active production jobs.
 */
export async function generateSingleOverstockConceptForRun(params: {
  companyId: string;
  runId: string;
  weekStart: string;
  trendBrief: TrendBrief;
  slot: OverstockSlotInput;
  existingConceptSummaries: string[];
}): Promise<{
  postRow: Record<string, unknown>;
  featuredProductId: string | null;
  hasConfirmedPhoto: boolean;
}> {
  const {
    companyId,
    runId,
    weekStart,
    trendBrief,
    slot,
    existingConceptSummaries,
  } = params;

  const brand = await fetchBrandConfig(companyId);
  const {
    buildCoordinatedPromotionsPromptSection,
    coordinatePromotionsWithOverstock,
  } = await import("@/lib/promotions/coordination");
  const { loadCompanyPromotions } = await import("@/lib/promotions/server");
  const isUatScope = weekStart >= "2099-01-01";
  const companyPromotions = await loadCompanyPromotions(companyId, {
    includeUat: isUatScope,
  });
  const promoCoordination = coordinatePromotionsWithOverstock({
    promotions: companyPromotions,
    overstockSkus: [slot.sku],
    referenceDateIso: weekStart,
    allowLegacyActive: true,
  });
  const coordinatedSummaryBySku: Record<string, string> = {};
  for (const [skuKey, coord] of Object.entries(
    promoCoordination.coordinatedBySku
  )) {
    coordinatedSummaryBySku[skuKey] = coord.summary;
  }

  const promotionsContext = buildCoordinatedPromotionsPromptSection({
    generalPromotions: promoCoordination.generalPromotions,
    otherProductPromotions: promoCoordination.otherProductPromotions,
    coordinatedOverstockPromos: Object.values(promoCoordination.coordinatedBySku),
  });
  const productLibraryContext = await getProductLibraryContext(companyId);
  const profile = parseVisualAudienceProfile(brand.visual_audience_profile);
  const demographicContext = buildIdeationDemographicContext(profile);

  const label = slot.productName
    ? `${slot.productName} (SKU ${slot.sku})`
    : `SKU ${slot.sku}`;
  const promo = coordinatedSummaryBySku[slot.sku.trim().toUpperCase()];
  const strategyBlock = slot.strategy
    ? `\nStrategy:\n- Angle: ${slot.strategy.campaign_angle}\n- Audience: ${slot.strategy.target_audience}\n- Customer need: ${slot.strategy.customer_problem}\n- Narrative: ${slot.strategy.narrative}`
    : "";
  const promoBlock = promo
    ? `\nCoordinated Approved Promotion (combine into this single concept): ${promo}`
    : "";

  const systemPrompt = [
    buildConceptsSystemPrompt(brand),
    `\nAudience demographic context:\n${demographicContext}`,
    promotionsContext,
    productLibraryContext,
    `\nSingle-concept addition instructions:
- Generate EXACTLY 1 additional inventory-driven product concept for ${label} to join the existing campaign for week ${weekStart}.${strategyBlock}${promoBlock}
- Communicate WHY the customer should buy the product — NEVER announce "excess inventory" or "overstock clearance" unless an approved promotion explicitly states it.
- NEVER disclose stock quantities, valuation, landed cost, invented discounts, invented prices, or unverified branch availability.
- If SKU ${slot.sku} appears in the confirmed active product library above, use content_type "Image", set creative_brief.production_mode to "protected_product", set creative_brief.featured_product_sku to "${slot.sku}", and end the concept with: FEATURE_PRODUCT: SKU ${slot.sku}.
- If SKU ${slot.sku} is NOT in the confirmed active product library above, set content_type to "Image", set creative_brief.featured_product_sku to "${slot.sku}", and do NOT fabricate packaging imagery.
- Submit exactly 1 item in the submit_campaign_concepts tool array.`,
  ]
    .filter(Boolean)
    .join("\n");

  const existingBlock =
    existingConceptSummaries.length > 0
      ? `\nExisting concepts already in this week's campaign (complement them; do not duplicate angles):\n${existingConceptSummaries
          .slice(0, 12)
          .map((s, i) => `${i + 1}. ${s}`)
          .join("\n")}`
      : "";

  const userPrompt = [
    "Existing campaign trend brief for this week:",
    renderTrendBriefBullets(trendBrief),
    existingBlock,
    `\nGenerate exactly 1 additional on-brand concept spotlighting ${label} via the submit_campaign_concepts tool.`,
  ]
    .filter(Boolean)
    .join("\n");

  const anthropic = getAnthropicClient();
  const response = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 1800,
    system: systemPrompt,
    tools: [SUBMIT_CAMPAIGN_CONCEPTS_TOOL],
    tool_choice: {
      type: "tool",
      name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
    },
    messages: [{ role: "user", content: userPrompt }],
  });

  if (response.usage) {
    const estimatedCostUsd = estimateClaudeCost(
      response.usage.input_tokens,
      response.usage.output_tokens
    );
    await logCostEvent({
      companyId,
      runId,
      provider: "claude",
      model: CLAUDE_MODEL,
      stepName: "overstock_add_to_campaign",
      estimatedCostUsd,
    });
  }

  const toolInput = getAnthropicToolInput(
    response.content as Array<{
      type: string;
      name?: string;
      input?: unknown;
    }>,
    SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME
  );
  const items =
    toolInput &&
    typeof toolInput === "object" &&
    Array.isArray((toolInput as { concepts?: unknown }).concepts)
      ? ((toolInput as { concepts: RawConceptResult[] }).concepts)
      : [];

  if (items.length === 0) {
    throw new Error("Claude did not return a valid concept for the overstock addition.");
  }

  const raw = items[0];
  const { cleanConcept, featuredProductRef } = parseConceptForInsert(
    raw.concept.trim()
  );
  const { id: featuredProductId } = await resolveFeaturedProductId(
    companyId,
    featuredProductRef ?? `SKU ${slot.sku}`,
    { preferredSkus: [slot.sku], isOverstockExtra: true }
  );

  const coordinatedPromo =
    promoCoordination.coordinatedBySku[slot.sku.trim().toUpperCase()]
      ?.promotion ?? null;

  let brief: CreativeBrief | null = parseCreativeBrief(raw.creative_brief);
  if (brief) {
    brief = {
      ...brief,
      featured_product_sku: slot.sku,
      ...(featuredProductId
        ? { production_mode: "protected_product" }
        : brief.production_mode === "protected_product"
          ? { production_mode: undefined }
          : {}),
    };
  }

  const postRow: Record<string, unknown> = {
    company_id: companyId,
    run_id: runId,
    platform: normalizePlatform(raw.platform),
    content_type: "Image",
    content_category: normalizeContentCategory(raw.content_category, 0),
    concept: cleanConcept,
    featured_product_id: featuredProductId,
    voice_over_script: null,
    suggested_time_tag: normalizeSuggestedTimeTag(raw.suggested_time_tag),
    gate1_status: "pending",
    gate2_status: "pending",
    pipeline_stage: "ideation",
    hashtags: [] as string[],
    overstock_recommendation_id: slot.sourceRecommendationId,
    overstock_selection_id: slot.selectionId || null,
    overstock_sku: slot.sku,
    overstock_slot_index: slot.slotIndex ?? 0,
    overstock_inventory_snapshot: (slot.inventorySnapshot ?? null) as Json | null,
    overstock_strategy: (slot.strategy ?? null) as Json | null,
    promotion_id: slot.promotionId ?? coordinatedPromo?.id ?? null,
    advertised_price:
      coordinatedPromo?.approved_selling_price != null
        ? Number(coordinatedPromo.approved_selling_price)
        : null,
    ...(brief
      ? {
          creative_brief: brief,
          production_mode: featuredProductId
            ? "protected_product"
            : (brief.production_mode ?? null),
          creative_style: brief.creative_style ?? null,
          aspect_ratio: brief.aspect_ratio ?? null,
        }
      : {
          production_mode: featuredProductId ? "protected_product" : null,
        }),
  };

  return {
    postRow,
    featuredProductId,
    hasConfirmedPhoto: Boolean(featuredProductId),
  };
}

/**
 * Generate one standalone overstock advertisement concept.
 * The returned row is intentionally not campaign-scoped: run_id and
 * overstock_selection_id stay null so the live company-consistency trigger
 * can persist the post. Gate 1 is approved by explicit operator confirmation.
 */
export async function generateStandaloneOverstockConcept(params: {
  companyId: string;
  sku: string;
  productName: string;
  platform: string;
  aspectRatio: string;
  inventorySnapshot: Record<string, unknown> | null;
  sellingPrice: number | null;
  standaloneBudget?: StandaloneBudgetController;
}): Promise<{
  postRow: Record<string, unknown>;
  featuredProductId: string | null;
  hasConfirmedPhoto: boolean;
}> {
  const brand = await fetchBrandConfig(params.companyId);
  const productLibraryContext = await getProductLibraryContext(params.companyId);
  const profile = parseVisualAudienceProfile(brand.visual_audience_profile);
  const demographicContext = buildIdeationDemographicContext(profile);
  const label = params.productName
    ? `${params.productName} (SKU ${params.sku})`
    : `SKU ${params.sku}`;
  const platformLabel = normalizePlatform(params.platform);

  const systemPrompt = [
    "You are a senior social media strategist generating one complete static product advertisement.",
    "",
    buildBrandVoiceContext(brand),
    "",
    `Target audience: ${brand.target_audience}`,
    `Industry: ${formatIndustries(brand.industry)}`,
    `Topics to avoid: ${brand.topics_to_avoid.join(", ") || "None specified"}`,
    `Audience demographic context:\n${demographicContext}`,
    productLibraryContext,
    "",
    creativeBriefPromptContract(),
    "",
    "Standalone advertisement instructions:",
    `- Generate EXACTLY 1 Image concept spotlighting ${label}.`,
    `- Platform must be ${platformLabel}.`,
    `- creative_brief.aspect_ratio must be ${params.aspectRatio}.`,
    "- Use content_type Image, creative_brief.production_mode protected_product, and featured_product_sku matching the SKU.",
    `- End the concept with: FEATURE_PRODUCT: SKU ${params.sku}.`,
    "- The finished advertisement must look like a genuine commercial advertisement: authentic product photograph, Tropical Battery branding, AI headline, supporting copy, and a call to action on a professional product-appropriate background.",
    "- Preserve the actual product appearance, proportions, label, and branding. Never invent packaging.",
    "- creative_brief.headline, supporting_text, and call_to_action are required and must be concise enough for the artwork.",
    "- Do not announce excess inventory or overstock clearance.",
    "- Never disclose stock quantities, valuation, landed cost, invented discounts, invented prices, or unverified branch availability.",
    params.sellingPrice != null
      ? `- Authoritative selling price on file is J$${Number(params.sellingPrice).toFixed(0)}. Mention a price only if it improves the advertisement, and never invent a different price or discount.`
      : "- Selling price is not confirmed. Do not invent a price.",
    "- Submit exactly 1 item in the submit_campaign_concepts tool array.",
  ]
    .filter(Boolean)
    .join("\n");

  const anthropic = getAnthropicClient();
  const conceptUser = `Generate exactly 1 standalone on-brand static advertisement concept for ${label} on ${platformLabel}.`;
  const createConcept = () =>
    anthropic.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: STANDALONE_CONCEPT_MAX_OUTPUT_TOKENS,
      system: systemPrompt,
      tools: [SUBMIT_CAMPAIGN_CONCEPTS_TOOL],
      tool_choice: {
        type: "tool",
        name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
      },
      messages: [
        {
          role: "user",
          content: conceptUser,
        },
      ],
    });

  const response = params.standaloneBudget
    ? await withStandalonePaidClaudeCall({
        budget: params.standaloneBudget,
        step: "concept",
        inputTokens: await countClaudeInputTokens({
          countTokens: (body) =>
            anthropic.messages.countTokens(
              body as unknown as Parameters<
                typeof anthropic.messages.countTokens
              >[0]
            ),
          body: {
            model: CLAUDE_MODEL,
            system: systemPrompt,
            tools: [SUBMIT_CAMPAIGN_CONCEPTS_TOOL],
            tool_choice: {
              type: "tool",
              name: SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME,
            },
            messages: [{ role: "user", content: conceptUser }],
          },
        }),
        maxOutputTokens: STANDALONE_CONCEPT_MAX_OUTPUT_TOKENS,
        call: createConcept,
        actualCostUsd: (result) =>
          result.usage
            ? estimateClaudeCost(
                result.usage.input_tokens,
                result.usage.output_tokens
              )
            : null,
      })
    : await createConcept();

  if (response.usage) {
    await logCostEvent({
      companyId: params.companyId,
      runId: null,
      provider: "claude",
      model: CLAUDE_MODEL,
      stepName: "overstock_generate_ad_now_concept",
      estimatedCostUsd: estimateClaudeCost(
        response.usage.input_tokens,
        response.usage.output_tokens
      ),
    });
  }

  const toolInput = getAnthropicToolInput(
    response.content as Array<{
      type: string;
      name?: string;
      input?: unknown;
    }>,
    SUBMIT_CAMPAIGN_CONCEPTS_TOOL_NAME
  );
  const items =
    toolInput &&
    typeof toolInput === "object" &&
    Array.isArray((toolInput as { concepts?: unknown }).concepts)
      ? ((toolInput as { concepts: RawConceptResult[] }).concepts)
      : [];

  if (items.length === 0) {
    throw new Error(
      "Claude did not return a valid concept for the standalone advertisement."
    );
  }

  const raw = items[0];
  const { cleanConcept, featuredProductRef } = parseConceptForInsert(
    raw.concept.trim()
  );
  const { id: featuredProductId } = await resolveFeaturedProductId(
    params.companyId,
    featuredProductRef ?? `SKU ${params.sku}`,
    { preferredSkus: [params.sku], isOverstockExtra: true }
  );

  let brief: CreativeBrief | null = parseCreativeBrief(raw.creative_brief);
  brief = {
    ...(brief ?? {}),
    featured_product_sku: params.sku,
    production_mode: "protected_product",
    aspect_ratio: params.aspectRatio as CreativeBrief["aspect_ratio"],
    headline: brief?.headline?.trim() || undefined,
    supporting_text: brief?.supporting_text ?? null,
    call_to_action: brief?.call_to_action ?? null,
    product_preservation_requirements:
      brief?.product_preservation_requirements ??
      "Preserve the authentic product photograph, proportions, label, and branding. Do not redraw or restyle the product.",
    brand_application_requirements:
      brief?.brand_application_requirements ??
      "Apply Tropical Battery branding, headline, supporting copy, and call to action as a commercial advertisement.",
    background_description:
      brief?.background_description ??
      "Professional product-appropriate commercial backdrop with clear space for logo and copy.",
    // Programmatic protected composition is the default commercial background.
    // AI empty plates remain opt-in through the existing protected-product policy.
    // This standalone path uses programmatic protected composition only.
    // Paid or external image fallback is disabled for Generate Ad Now.
    background_source: "programmatic",
    layout_id: brief?.layout_id ?? "product_spotlight",
    creative_style: brief?.creative_style ?? "premium_studio",
  };

  if (!brief.headline) {
    throw new Error(
      "Standalone advertisement concept is missing an artwork headline."
    );
  }
  if (!featuredProductId) {
    throw new Error(
      `Confirmed product photograph for SKU ${params.sku} could not be linked. Refusing to generate an advertisement without the authentic photo.`
    );
  }

  const conceptWithFeature = cleanConcept.includes("FEATURE_PRODUCT:")
    ? cleanConcept
    : `${cleanConcept}\nFEATURE_PRODUCT: SKU ${params.sku}`;

  const postRow: Record<string, unknown> = {
    company_id: params.companyId,
    run_id: null,
    platform: platformLabel,
    content_type: "Image",
    content_category: normalizeContentCategory(raw.content_category, 0),
    concept: conceptWithFeature,
    featured_product_id: featuredProductId,
    voice_over_script: null,
    suggested_time_tag: normalizeSuggestedTimeTag(raw.suggested_time_tag),
    gate1_status: "approved",
    gate2_status: "pending",
    gate1_reviewed_at: new Date().toISOString(),
    pipeline_stage: "copywriting",
    hashtags: [] as string[],
    overstock_recommendation_id: null,
    overstock_selection_id: null,
    overstock_sku: params.sku,
    overstock_slot_index: null,
    overstock_inventory_snapshot: (params.inventorySnapshot ??
      null) as Json | null,
    advertised_price: params.sellingPrice,
    publication_authorization_status: "none",
    publish_authorized_at: null,
    publish_authorized_by: null,
    scheduled_at: null,
    creative_brief: brief,
    production_mode: "protected_product",
    creative_style: brief.creative_style ?? null,
    aspect_ratio: params.aspectRatio,
  };

  return {
    postRow,
    featuredProductId,
    hasConfirmedPhoto: true,
  };
}
