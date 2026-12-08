import { randomUUID } from "crypto";

import { generateCaption } from "@/lib/agents/copywriter";
import { runTrendScout } from "@/lib/agents/trend-scout";
import { produceVisual } from "@/lib/agents/visual";
import {
  consumeLiveUatBudget,
  ensureLiveUatBudgetFile,
  getLiveUatBudgetState,
} from "@/lib/live-uat/budget";
import {
  generateLiveUatConcepts,
  parseLiveUatConceptsFromRawPayload,
  persistLiveUatConcepts,
  type LiveUatConcept,
} from "@/lib/live-uat/ideation";
import {
  readLatestLiveUatRawArtifact,
  saveLiveUatRawArtifact,
} from "@/lib/live-uat/artifacts";
import { normalizeLiveUatCreativeBrief } from "@/lib/live-uat/brief-normalize";
import {
  activeLiveUatConceptFilter,
  isLiveUatPost,
} from "@/lib/live-uat/isolation";
import { getActiveLiveUatProfile } from "@/lib/live-uat/constants";
import {
  listLiveUatProductRefs,
  resolveLiveUatFeaturedProductId,
} from "@/lib/live-uat/product-refs";
import {
  detectLiveUatScenario,
  enforceLiveUatScenarioBrief,
  liveUatScenarioRequirements,
} from "@/lib/live-uat/scenario";
import {
  appendLiveUatEvent,
  createEmptyLiveUatSession,
  isLiveUatChargeAuthorized,
  readLiveUatSession,
  writeLiveUatSession,
  type LiveUatSession,
} from "@/lib/live-uat/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSingleCompanyId } from "@/lib/config/single-company";
import type { BrandConfig } from "@/lib/supabase/types";
import type { TrendBrief } from "@/lib/agents/types";
import {
  getFallbackImageProvider,
  getPrimaryImageProvider,
  probeCloudflareWorkersAi,
} from "@/lib/creative/image-providers";
import { getCreativeGenerationPolicy } from "@/lib/creative/policy";

function assertLocalOnly() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Live UAT is local-development only.");
  }
}

function touchSession(
  session: LiveUatSession,
  patch: Partial<LiveUatSession>,
  event?: string
): LiveUatSession {
  const next: LiveUatSession = {
    ...session,
    ...patch,
    updatedAt: new Date().toISOString(),
    budget: getLiveUatBudgetState(),
    events: event
      ? [...session.events, { at: new Date().toISOString(), message: event }]
      : session.events,
  };
  writeLiveUatSession(next);
  return next;
}

async function loadBrand(companyId: string): Promise<BrandConfig> {
  const admin = createAdminClient();
  const { data: brand, error: brandError } = await admin
    .from("brand_configs")
    .select("*")
    .eq("company_id", companyId)
    .single();
  if (brandError || !brand) {
    throw new Error(brandError?.message ?? "Brand config missing.");
  }
  return brand as BrandConfig;
}

async function persistConceptsFromList(
  companyId: string,
  concepts: LiveUatConcept[]
): Promise<string[]> {
  const featuredIds = concepts.map((c) =>
    resolveLiveUatFeaturedProductId({
      featuredProductId: null,
      featuredSku: c.creative_brief?.featured_product_sku ?? null,
      productionMode: c.creative_brief?.production_mode ?? null,
      creativeStyle: c.creative_brief?.creative_style ?? null,
      backgroundDescription: c.creative_brief?.background_description ?? null,
    })
  );
  return persistLiveUatConcepts({
    companyId,
    concepts,
    featuredProductIds: featuredIds,
  });
}

/** Attempt to reparse a saved ideation raw artifact — no paid API call. */
export function tryRecoverIdeationFromArtifact(): {
  concepts: LiveUatConcept[];
  path: string;
} | null {
  const artifact = readLatestLiveUatRawArtifact("ideation");
  if (!artifact) return null;
  try {
    const concepts = parseLiveUatConceptsFromRawPayload(artifact.payload);
    return { concepts, path: artifact.path };
  } catch {
    return null;
  }
}

export async function getLiveUatStatus() {
  assertLocalOnly();
  const admin = createAdminClient();
  const companyId = getSingleCompanyId();
  const profile = getActiveLiveUatProfile();
  const session = readLiveUatSession();
  const budget = ensureLiveUatBudgetFile();
  const recovery = tryRecoverIdeationFromArtifact();
  const { data: posts } = await admin
    .from("posts")
    .select(
      "id, concept, content_category, gate1_status, gate2_status, pipeline_stage, production_mode, creative_style, aspect_ratio, featured_product_id, image_url, caption, hashtags, media_provider, visual_prompt, error_message, edit_feedback, created_at, updated_at"
    )
    .eq("company_id", companyId)
    .ilike("concept", activeLiveUatConceptFilter())
    .order("created_at", { ascending: true });

  const policy = getCreativeGenerationPolicy();
  return {
    authorized: isLiveUatChargeAuthorized(),
    profile: {
      id: profile.id,
      label: profile.label,
      marker: profile.marker,
      conceptCount: profile.conceptCount,
      scenarioGuided: profile.scenarioGuided,
      usdCeiling: profile.usdCeiling,
    },
    costEstimate: getValidationClaudeCostEstimate(),
    session,
    budget,
    productRefs: listLiveUatProductRefs(),
    posts: posts ?? [],
    recovery: {
      ideationRawAvailable: Boolean(recovery),
      ideationRawPath: recovery?.path ?? null,
      originalResponseRecoverable: Boolean(recovery),
    },
    providers: {
      primary: getPrimaryImageProvider(),
      fallback: getFallbackImageProvider(),
      cloudflareEnabled: policy.cloudflareEnabled,
      replicateFallbackEnabled: policy.replicateFallbackEnabled,
      replicatePaidFallbackAuthorized: policy.replicatePaidFallbackAuthorized,
      cloudflareFreeOnly: policy.cloudflareFreeOnly,
    },
    flags: {
      schnellEnabled: process.env.CREATIVE_FLUX_SCHNELL_ENABLED === "true",
      protectedAiBackground:
        process.env.CREATIVE_PROTECTED_AI_BACKGROUND === "true",
      kontextEnabled: process.env.CREATIVE_FLUX_KONTEXT_ENABLED === "true",
      cloudflareEnabled: policy.cloudflareEnabled,
    },
  };
}

/** Pre-authorization Claude spend band for the active validation profile. */
export function getValidationClaudeCostEstimate() {
  const profile = getActiveLiveUatProfile();
  // Anchored to measured Phase 2.3 Live UAT Claude costs (2026-12-08), scaled for 7 concepts.
  const trend = { low: 0.09, high: 0.15 };
  const ideation = { low: 0.05, high: 0.12 };
  const captions = {
    low: 0.01 * profile.budgetMax.caption,
    high: 0.025 * profile.budgetMax.caption,
  };
  const visualPrompts = {
    low: 0.004 * profile.budgetMax.visual_prompt,
    high: 0.012 * profile.budgetMax.visual_prompt,
  };
  const low =
    trend.low + ideation.low + captions.low + visualPrompts.low;
  const high =
    trend.high + ideation.high + captions.high + visualPrompts.high;
  return {
    currency: "USD",
    profileId: profile.id,
    assumptions: {
      model: "claude-sonnet-4-6",
      trendCalls: profile.budgetMax.trend_research,
      ideationCalls: profile.budgetMax.ideation,
      captionCalls: profile.budgetMax.caption,
      visualPromptCalls: profile.budgetMax.visual_prompt,
      claudeRetries: profile.budgetMax.claude_retry,
      cloudflareImages: profile.budgetMax.cloudflare,
      cloudflareCostUsd: 0,
      replicateCostUsd: 0,
    },
    estimatedClaudeUsd: {
      low: Number(low.toFixed(2)),
      high: Number(high.toFixed(2)),
      recommendedAuthorization: Number(Math.ceil(high * 100) / 100),
    },
    notes: [
      "Estimate only — present for approval before setting CREATIVE_LIVE_UAT_AUTHORIZED=true.",
      "Cloudflare Workers AI remains free-plan ($0 logged). Replicate/Kontext/Creatomate/Veo/Zernio stay disabled.",
      "Prior Phase 2.3 session counters under reports/phase2-live-uat/ are untouched.",
    ],
  };
}

/**
 * Repair creative_brief / featured_product_id from the saved ideation raw artifact.
 * No Claude or image provider calls.
 */
export async function repairLiveUatBriefsFromArtifact(): Promise<{
  repaired: number;
  details: Array<{ postId: string; mode: string | null; sku: string | null }>;
}> {
  assertLocalOnly();
  const artifact = readLatestLiveUatRawArtifact("ideation");
  if (!artifact) {
    throw new Error("No ideation raw artifact available for brief repair.");
  }
  const concepts = parseLiveUatConceptsFromRawPayload(artifact.payload);
  const companyId = getSingleCompanyId();
  const admin = createAdminClient();
  const { data: posts } = await admin
    .from("posts")
    .select("id, concept")
    .eq("company_id", companyId)
    .ilike("concept", activeLiveUatConceptFilter())
    .order("created_at", { ascending: true });

  const details: Array<{
    postId: string;
    mode: string | null;
    sku: string | null;
    scenario: string | null;
    featuredProductId: string | null;
  }> = [];
  let repaired = 0;
  const rows = posts ?? [];
  const profile = getActiveLiveUatProfile();

  function normalizeKey(value: string): string {
    return value
      .replace(/__PHASE23_LIVE_UAT__/gi, "")
      .replace(/__PHASE24_VAL_UAT__/gi, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  for (const post of rows) {
    const postKey = normalizeKey(post.concept ?? "");
    const concept =
      concepts.find((c) => {
        const key = normalizeKey(c.concept);
        return (
          key &&
          postKey &&
          (postKey.includes(key.slice(0, 40)) ||
            key.includes(postKey.slice(0, 40)))
        );
      }) ??
      (profile.scenarioGuided
        ? concepts.find(
            (c) =>
              detectLiveUatScenario(c.concept) ===
              detectLiveUatScenario(post.concept)
          )
        : undefined);

    const rawBrief =
      concept?.creative_brief ??
      normalizeLiveUatCreativeBrief(null, {
        concept: post.concept ?? "",
        contentCategory: concept?.content_category,
      }) ??
      null;
    const brief = profile.scenarioGuided
      ? enforceLiveUatScenarioBrief(post.concept ?? "", rawBrief)
      : rawBrief ??
        enforceLiveUatScenarioBrief(post.concept ?? "", null);
    const scenario = profile.scenarioGuided
      ? detectLiveUatScenario(post.concept)
      : null;
    const req = liveUatScenarioRequirements(scenario);
    const featuredId =
      req?.featuredProductId ??
      resolveLiveUatFeaturedProductId({
        featuredSku: brief.featured_product_sku ?? null,
        productionMode: brief.production_mode ?? null,
        creativeStyle: brief.creative_style ?? null,
        backgroundDescription: brief.background_description ?? null,
      });

    if (!brief.headline?.trim()) {
      throw new Error(
        `Repair refused for ${post.id}: missing customer-facing headline after artifact normalize.`
      );
    }
    if (req?.requiresAuthenticPhoto && !featuredId) {
      throw new Error(
        `Repair refused for ${post.id}: scenario ${scenario} requires an authentic product photograph.`
      );
    }

    const { error } = await admin
      .from("posts")
      .update({
        creative_brief: brief,
        production_mode: brief.production_mode ?? null,
        creative_style: brief.creative_style ?? null,
        aspect_ratio: brief.aspect_ratio ?? "1:1",
        featured_product_id: featuredId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", post.id);
    if (error) {
      throw new Error(`Brief repair failed for ${post.id}: ${error.message}`);
    }
    repaired += 1;
    details.push({
      postId: post.id,
      mode: brief.production_mode ?? null,
      sku: brief.featured_product_sku ?? null,
      scenario,
      featuredProductId: featuredId,
    });
  }
  appendLiveUatEvent(
    `Repaired ${repaired} Live UAT creative briefs from raw artifact (no API calls).`
  );
  return { repaired, details };
}

/**
 * Image-only retry: reuse caption + visual_prompt + creative brief.
 * Uses Cloudflare budget — does not call Claude or reset Replicate counters.
 */
export async function retryLiveUatImageOnly(postId: string) {
  assertLocalOnly();
  if (!isLiveUatChargeAuthorized()) {
    throw new Error(
      "Live UAT image retry blocked. Set CREATIVE_LIVE_UAT_AUTHORIZED=true after explicit approval."
    );
  }

  const admin = createAdminClient();
  const companyId = getSingleCompanyId();
  const { data: post, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !post) throw new Error(error?.message ?? "Post not found.");
  if (!isLiveUatPost(post)) throw new Error("Not a Live UAT post.");
  if (!post.visual_prompt?.trim()) {
    throw new Error(
      "Post has no visual_prompt to reuse. Image-only retry will not call Claude."
    );
  }
  if (!post.creative_brief) {
    await repairLiveUatBriefsFromArtifact();
  }

  const brand = await loadBrand(companyId);
  const previousImageUrl = post.image_url;

  // Persist prior fallback URL in edit_feedback metadata prefix for recovery.
  if (previousImageUrl && post.media_provider === "template-composition") {
    await admin
      .from("posts")
      .update({
        error_message: `Previous template-fallback retained until AI image succeeds. prior_image=${previousImageUrl}`,
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);
  }

  try {
    await produceVisual({
      postId,
      companyId,
      brandConfig: brand,
      concept: post.concept ?? "",
      contentType: "image",
      imageOnly: true,
      context: { companyId, postId },
    });
  } catch (err) {
    appendLiveUatEvent(
      `Image-only retry failed for ${postId}: ${err instanceof Error ? err.message : String(err)}`
    );
    // Restore previous artwork if produceVisual cleared/failed mid-flight.
    if (previousImageUrl) {
      await admin
        .from("posts")
        .update({
          image_url: previousImageUrl,
          media_provider: post.media_provider,
          pipeline_stage: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId);
    }
    throw err;
  }

  const { data: refreshed } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .single();
  appendLiveUatEvent(`Image-only Cloudflare retry completed for ${postId}`);
  const session = readLiveUatSession();
  if (session) {
    session.status = "review";
    session.budget = getLiveUatBudgetState();
    session.updatedAt = new Date().toISOString();
    writeLiveUatSession(session);
  }
  return refreshed;
}

export async function getCloudflareProbeStatus() {
  assertLocalOnly();
  return probeCloudflareWorkersAi();
}

/**
 * Trend + ideation. Persists mid-flight so a later stage can resume without
 * repeating a successful earlier stage.
 */
export async function startLiveUatSession(): Promise<LiveUatSession> {
  assertLocalOnly();
  if (!isLiveUatChargeAuthorized()) {
    throw new Error(
      "Live UAT chargeable start blocked. Set CREATIVE_LIVE_UAT_AUTHORIZED=true after explicit approval."
    );
  }

  const existing = readLiveUatSession();
  const budget = getLiveUatBudgetState();
  if (
    existing &&
    (existing.status === "concepts_ready" ||
      existing.status === "review" ||
      existing.status === "producing") &&
    existing.postIds.length > 0
  ) {
    throw new Error(
      "Live UAT session already has concepts. Use the existing posts or Resume — do not restart."
    );
  }
  if (budget.trend_research.used >= budget.trend_research.max) {
    throw new Error(
      "Trend research budget already consumed. Use Resume failed stage instead of Start."
    );
  }

  const companyId = getSingleCompanyId();
  const brand = await loadBrand(companyId);
  ensureLiveUatBudgetFile();

  let session = createEmptyLiveUatSession({
    id: randomUUID(),
    status: "running_trend",
    authorized: true,
    events: [
      {
        at: new Date().toISOString(),
        message: "Live UAT start: trend research beginning.",
      },
    ],
    budget: getLiveUatBudgetState(),
  });
  writeLiveUatSession(session);

  consumeLiveUatBudget("trend_research", "Live UAT trend research");

  let trendBrief: TrendBrief;
  try {
    trendBrief = await runTrendScout(brand, {
      companyId,
      runId: undefined,
      strict: true,
      onRawResponse: (payload) => {
        const path = saveLiveUatRawArtifact({
          stage: "trend_research",
          payload,
          meta: { companyId, model: "claude-sonnet-4-6" },
        });
        session = touchSession(
          session,
          {
            rawArtifactPaths: {
              ...session.rawArtifactPaths,
              trend_research: path,
            },
          },
          `Trend raw artifact saved: ${path}`
        );
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    touchSession(
      session,
      { status: "failed", lastError: message },
      `Trend research failed after budget consume: ${message}`
    );
    throw new Error(
      `Live UAT trend research failed (request already counted): ${message}`
    );
  }

  session = touchSession(
    session,
    {
      status: "trend_complete",
      trendBrief,
      lastError: null,
    },
    "Trend research completed and persisted."
  );

  session = touchSession(
    session,
    { status: "running_ideation" },
    "Ideation beginning."
  );

  let concepts: LiveUatConcept[];
  try {
    concepts = await generateLiveUatConcepts({
      companyId,
      brand,
      trendBrief,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const artifact = readLatestLiveUatRawArtifact("ideation");
    touchSession(
      session,
      {
        status: "failed",
        lastError: message,
        rawArtifactPaths: {
          ...session.rawArtifactPaths,
          ideation: artifact?.path ?? null,
        },
      },
      `Ideation failed after API (budget counted). ${message}`
    );
    throw new Error(
      `Live UAT ideation failed after Claude response (request counted; use Resume): ${message}`
    );
  }

  const postIds = await persistConceptsFromList(companyId, concepts);
  return touchSession(
    session,
    {
      status: "concepts_ready",
      postIds,
      lastError: null,
    },
    `Ideation persisted ${postIds.length} Live UAT concepts.`
  );
}

/**
 * Resume after a failed ideation (or mid-flight crash).
 * Never resets counters. Prefers local raw recovery; otherwise uses claude_retry.
 */
export async function resumeLiveUatSession(): Promise<LiveUatSession> {
  assertLocalOnly();
  if (!isLiveUatChargeAuthorized()) {
    throw new Error(
      "Live UAT resume blocked. Set CREATIVE_LIVE_UAT_AUTHORIZED=true after explicit approval."
    );
  }

  const companyId = getSingleCompanyId();
  const brand = await loadBrand(companyId);
  ensureLiveUatBudgetFile();

  let session =
    readLiveUatSession() ??
    createEmptyLiveUatSession({
      status: "failed",
      authorized: true,
      events: [
        {
          at: new Date().toISOString(),
          message:
            "Session reconstructed after crash: prior start failed before session persist completed.",
        },
      ],
      lastError:
        "Prior Live UAT start failed during ideation JSON parse. Trend + ideation budgets already consumed.",
    });

  if (session.postIds.length > 0 && session.status === "concepts_ready") {
    return session;
  }

  // 1) Local recovery — no paid call.
  const recovered = tryRecoverIdeationFromArtifact();
  if (recovered) {
    const postIds = await persistConceptsFromList(companyId, recovered.concepts);
    return touchSession(
      session,
      {
        status: "concepts_ready",
        postIds,
        lastError: null,
        rawArtifactPaths: {
          ...session.rawArtifactPaths,
          ideation: recovered.path,
        },
      },
      `Resumed via local raw recovery from ${recovered.path} (no API call).`
    );
  }

  // 2) Need a trend brief for ideation retry.
  let trendBrief = session.trendBrief;
  let usedFallback = Boolean(session.trendRecoveredViaFallback);
  if (!trendBrief) {
    const trendArtifact = readLatestLiveUatRawArtifact("trend_research");
    if (trendArtifact) {
      try {
        const { parseStructuredJson } = await import(
          "@/lib/agents/structured-json"
        );
        const payload = trendArtifact.payload as {
          text?: string;
          content?: Array<{ type: string; text?: string }>;
        };
        const text =
          typeof payload.text === "string"
            ? payload.text
            : Array.isArray(payload.content)
              ? payload.content
                  .filter((b) => b.type === "text" && b.text)
                  .map((b) => b.text as string)
                  .join("\n")
              : "";
        if (!text) throw new Error("Trend artifact has no text.");
        const extracted = parseStructuredJson<{
          angles: TrendBrief["angles"];
        }>(text, { expectObject: true });
        if (extracted.truncated) {
          throw new Error("Trend artifact appears truncated.");
        }
        trendBrief = {
          fallback_used: false,
          generated_at: new Date().toISOString(),
          industry: Array.isArray(brand.industry)
            ? brand.industry.join(", ")
            : String(brand.industry ?? ""),
          angles: extracted.value.angles,
          raw_text: text,
        };
        session = touchSession(
          session,
          { trendBrief, status: "trend_complete" },
          `Recovered trend brief from raw artifact ${trendArtifact.path}.`
        );
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        session = touchSession(
          session,
          { lastError: detail },
          `Trend artifact present but unusable: ${detail}`
        );
      }
    }
  }

  if (!trendBrief) {
    // Live trend text was never persisted (pre-fix crash). Continue with
    // brand fallback so ideation can resume without a second trend charge.
    const { buildFallbackBriefForLiveUat } = await import(
      "@/lib/live-uat/trend-fallback"
    );
    trendBrief = buildFallbackBriefForLiveUat(brand);
    usedFallback = true;
    session = touchSession(
      session,
      {
        trendBrief,
        trendRecoveredViaFallback: true,
        status: "trend_complete",
      },
      "Live trend brief was not persisted after the paid trend call. Resume uses brand-fallback angles so ideation can continue without repeating trend_research. Review carefully."
    );
  }

  session = touchSession(
    session,
    { status: "running_ideation", lastError: null },
    usedFallback
      ? "Resuming ideation with claude_retry (fallback trend angles)."
      : "Resuming ideation with claude_retry."
  );

  let concepts: LiveUatConcept[];
  try {
    concepts = await generateLiveUatConcepts({
      companyId,
      brand,
      trendBrief,
      budgetKey: "claude_retry",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const artifact = readLatestLiveUatRawArtifact("ideation");
    touchSession(
      session,
      {
        status: "failed",
        lastError: message,
        rawArtifactPaths: {
          ...session.rawArtifactPaths,
          ideation: artifact?.path ?? null,
        },
      },
      `Resume ideation failed (claude_retry counted): ${message}`
    );
    throw new Error(
      `Live UAT resume ideation failed (claude_retry counted): ${message}`
    );
  }

  const postIds = await persistConceptsFromList(companyId, concepts);
  return touchSession(
    session,
    {
      status: "concepts_ready",
      postIds,
      lastError: null,
    },
    `Resume persisted ${postIds.length} Live UAT concepts.`
  );
}

export async function approveLiveUatConcept(postId: string) {
  assertLocalOnly();
  const admin = createAdminClient();
  const companyId = getSingleCompanyId();
  const { data: post, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !post) throw new Error(error?.message ?? "Post not found.");
  if (!isLiveUatPost(post)) {
    throw new Error("Not a Live UAT post.");
  }

  const { data: updated, error: updateError } = await admin
    .from("posts")
    .update({
      gate1_status: "approved",
      gate1_reviewed_at: new Date().toISOString(),
      pipeline_stage: "live_uat",
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId)
    .select("*")
    .single();
  if (updateError || !updated) {
    throw new Error(updateError?.message ?? "Gate 1 approve failed.");
  }
  appendLiveUatEvent(`Gate 1 approved ${postId}`);
  return updated;
}

export async function advanceLiveUatPost(postId: string, asRetry = false) {
  assertLocalOnly();
  if (!isLiveUatChargeAuthorized()) {
    throw new Error(
      "Live UAT production blocked. Set CREATIVE_LIVE_UAT_AUTHORIZED=true after explicit approval."
    );
  }

  const admin = createAdminClient();
  const companyId = getSingleCompanyId();
  const { data: post, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !post) throw new Error(error?.message ?? "Post not found.");
  if (!isLiveUatPost(post)) throw new Error("Not a Live UAT post.");
  if (post.gate1_status !== "approved") {
    throw new Error("Approve Gate 1 before advancing production.");
  }
  if (post.content_type?.toLowerCase() === "video") {
    throw new Error("Video is disabled for Live UAT.");
  }

  if (asRetry) {
    consumeLiveUatBudget("claude_retry", "Live UAT Claude retry");
  }

  consumeLiveUatBudget("caption", "Live UAT caption");
  consumeLiveUatBudget("visual_prompt", "Live UAT visual prompt");

  const brand = await loadBrand(companyId);

  const featuredId = resolveLiveUatFeaturedProductId({
    featuredProductId: post.featured_product_id,
    featuredSku: (post.creative_brief as { featured_product_sku?: string } | null)
      ?.featured_product_sku,
    productionMode: post.production_mode,
    creativeStyle: post.creative_style,
    backgroundDescription: (
      post.creative_brief as { background_description?: string } | null
    )?.background_description,
  });

  if (featuredId && featuredId !== post.featured_product_id) {
    await admin
      .from("posts")
      .update({ featured_product_id: featuredId })
      .eq("id", postId);
  }

  await admin
    .from("posts")
    .update({
      pipeline_stage: "copywriting",
      gate2_status: asRetry ? "pending" : post.gate2_status,
      edit_feedback: asRetry ? null : post.edit_feedback,
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId);

  const platform = (post.platform ?? "instagram").toLowerCase();
  const captionPlatform =
    platform === "linkedin"
      ? "linkedin"
      : platform === "x" || platform === "twitter"
        ? "x"
        : platform === "facebook"
          ? "facebook"
          : "instagram";

  try {
    await generateCaption(
      companyId,
      postId,
      captionPlatform,
      post.concept ?? ""
    );

    await produceVisual({
      postId,
      companyId,
      brandConfig: brand,
      concept: post.concept ?? "",
      contentType: "image",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await admin
      .from("posts")
      .update({
        error_message: message,
        pipeline_stage: "live_uat",
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);
    appendLiveUatEvent(
      `Advance failed for ${postId} (budgets already counted): ${message}`
    );
    throw new Error(
      `Live UAT production failed after budget consume: ${message}`
    );
  }

  const { data: refreshed } = await admin
    .from("posts")
    .update({
      pipeline_stage: "ready",
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId)
    .select("*")
    .single();

  appendLiveUatEvent(
    `${asRetry ? "Retry" : "Advance"} completed for ${postId}`
  );
  const session = readLiveUatSession();
  if (session) {
    session.status = "review";
    session.budget = getLiveUatBudgetState();
    session.updatedAt = new Date().toISOString();
    writeLiveUatSession(session);
  }

  return refreshed;
}

export async function rejectLiveUatForRetry(postId: string, feedback: string) {
  assertLocalOnly();
  const admin = createAdminClient();
  const companyId = getSingleCompanyId();
  const { data: post, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !post) throw new Error(error?.message ?? "Post not found.");
  if (!isLiveUatPost(post)) throw new Error("Not a Live UAT post.");

  const { data: updated, error: updateError } = await admin
    .from("posts")
    .update({
      gate2_status: "edit_requested",
      edit_feedback: feedback.slice(0, 500),
      pipeline_stage: "live_uat",
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId)
    .select("*")
    .single();
  if (updateError || !updated) {
    throw new Error(updateError?.message ?? "Reject failed.");
  }
  appendLiveUatEvent(`Reject/retry requested for ${postId}`);
  return updated;
}
