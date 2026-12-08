import Anthropic from "@anthropic-ai/sdk";

import {
  estimateClaudeCost,
  logCostEvent,
} from "@/lib/agents/cost-tracking";
import {
  getAnthropicTextBlocks,
  getAnthropicToolInput,
  parseStructuredJson,
  StructuredJsonError,
} from "@/lib/agents/structured-json";
import type { TrendBrief } from "@/lib/agents/types";
import type { CreativeBrief } from "@/lib/creative/brief";
import {
  getActiveLiveUatProfile,
  LIVE_UAT_MARKERS,
  LIVE_UAT_NORMAL_IDEATION_GUIDANCE,
  LIVE_UAT_SCENARIO_GUIDANCE,
} from "@/lib/live-uat/constants";
import { consumeLiveUatBudget } from "@/lib/live-uat/budget";
import { saveLiveUatRawArtifact } from "@/lib/live-uat/artifacts";
import { normalizeLiveUatCreativeBrief } from "@/lib/live-uat/brief-normalize";
import { withLiveUatMarker } from "@/lib/live-uat/isolation";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig } from "@/lib/supabase/types";

const CLAUDE_MODEL = "claude-sonnet-4-6";
const SUBMIT_TOOL = "submit_live_uat_concepts";

export type LiveUatConcept = {
  platform: string;
  concept: string;
  content_type: string;
  content_category: string;
  suggested_time_tag: string;
  creative_brief: CreativeBrief | null;
};

function getAnthropicClient() {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("Missing ANTHROPIC_API_KEY.");
  return new Anthropic({ apiKey: key });
}

function buildConceptTool(conceptCount: number): Anthropic.Tool {
  return {
    name: SUBMIT_TOOL,
    description: `Submit exactly ${conceptCount} Image post concepts with structured creative briefs for Live UAT.`,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["concepts"],
      properties: {
        concepts: {
          type: "array",
          minItems: conceptCount,
          maxItems: conceptCount,
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "platform",
              "concept",
              "content_type",
              "content_category",
              "suggested_time_tag",
              "creative_brief",
            ],
            properties: {
              platform: { type: "string" },
              concept: { type: "string" },
              content_type: { type: "string", enum: ["Image"] },
              content_category: {
                type: "string",
                enum: ["educational", "promotional", "engagement"],
              },
              suggested_time_tag: { type: "string" },
              creative_brief: {
                type: "object",
                additionalProperties: true,
                properties: {
                  production_mode: { type: "string" },
                  creative_style: { type: "string" },
                  layout_id: { type: "string" },
                  aspect_ratio: { type: "string" },
                  headline: { type: "string" },
                  supporting_text: { type: "string" },
                  call_to_action: { type: "string" },
                  background_description: { type: "string" },
                  background_source: { type: "string" },
                  featured_product_sku: { type: "string" },
                  verified_product_facts: {
                    type: "array",
                    items: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

function stripKnownMarkers(conceptText: string): string {
  let next = conceptText;
  for (const marker of LIVE_UAT_MARKERS) {
    next = next.replaceAll(marker, "");
  }
  return next.trim();
}

function mapConcepts(parsed: unknown[], expectedCount: number): LiveUatConcept[] {
  if (parsed.length !== expectedCount) {
    throw new Error(
      `Live UAT ideation expected ${expectedCount} concepts, received ${parsed.length}. Incomplete or invalid marketing data rejected.`
    );
  }

  return parsed.map((item, index) => {
    const row = item as Record<string, unknown>;
    const conceptText = String(row.concept ?? "").trim();
    if (!conceptText) {
      throw new Error(`Live UAT concept ${index + 1} missing concept text.`);
    }
    const contentType = String(row.content_type ?? "Image");
    if (contentType.toLowerCase() !== "image") {
      throw new Error(
        `Live UAT concept ${index + 1} must be Image (received ${contentType}).`
      );
    }
    return {
      platform: String(row.platform ?? "Instagram"),
      concept: withLiveUatMarker(stripKnownMarkers(conceptText)),
      content_type: "Image",
      content_category: String(row.content_category ?? "promotional"),
      suggested_time_tag: String(row.suggested_time_tag ?? "anytime"),
      creative_brief: normalizeLiveUatCreativeBrief(row.creative_brief, {
        contentCategory: String(row.content_category ?? "promotional"),
        concept: conceptText,
      }),
    };
  });
}

/** Local recovery path — parse a previously saved raw Claude payload with no API call. */
export function parseLiveUatConceptsFromRawPayload(payload: unknown): LiveUatConcept[] {
  const expectedCount = getActiveLiveUatProfile().conceptCount;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (Array.isArray(record.concepts)) {
      return mapConcepts(record.concepts, expectedCount);
    }
    if (Array.isArray(record.content)) {
      const toolInput = getAnthropicToolInput(
        record.content as Array<{ type: string; name?: string; input?: unknown }>,
        SUBMIT_TOOL
      );
      if (toolInput && typeof toolInput === "object") {
        const concepts = (toolInput as { concepts?: unknown[] }).concepts;
        if (Array.isArray(concepts)) return mapConcepts(concepts, expectedCount);
      }
      const text = getAnthropicTextBlocks(
        record.content as Array<{ type: string; text?: string }>
      );
      if (text.trim()) {
        const extracted = parseStructuredJson<unknown[]>(text, { expectArray: true });
        if (extracted.truncated) {
          throw new StructuredJsonError(
            "Saved ideation response appears truncated; refusing incomplete marketing data.",
            { truncated: true, raw: text }
          );
        }
        return mapConcepts(extracted.value, expectedCount);
      }
    }
    if (typeof record.text === "string" && record.text.trim()) {
      const extracted = parseStructuredJson<{ concepts?: unknown[] } | unknown[]>(
        record.text,
        {}
      );
      const value = extracted.value;
      if (Array.isArray(value)) return mapConcepts(value, expectedCount);
      if (
        value &&
        typeof value === "object" &&
        Array.isArray((value as { concepts?: unknown[] }).concepts)
      ) {
        return mapConcepts(
          (value as { concepts: unknown[] }).concepts,
          expectedCount
        );
      }
    }
  }
  if (typeof payload === "string") {
    const extracted = parseStructuredJson<unknown[]>(payload, { expectArray: true });
    if (extracted.truncated) {
      throw new StructuredJsonError(
        "Saved ideation response appears truncated; refusing incomplete marketing data.",
        { truncated: true, raw: payload }
      );
    }
    return mapConcepts(extracted.value, expectedCount);
  }
  throw new Error("Saved ideation artifact could not be interpreted as concepts.");
}

export async function generateLiveUatConcepts(params: {
  companyId: string;
  brand: BrandConfig;
  trendBrief: TrendBrief;
  /** When retrying after a failed parse, charge Claude retry instead of ideation. */
  budgetKey?: "ideation" | "claude_retry";
}): Promise<LiveUatConcept[]> {
  const profile = getActiveLiveUatProfile();
  const conceptCount = profile.conceptCount;
  const budgetKey = params.budgetKey ?? "ideation";
  consumeLiveUatBudget(
    budgetKey,
    budgetKey === "claude_retry"
      ? "Live UAT Claude retry (ideation)"
      : "Live UAT ideation"
  );

  const guidance = profile.scenarioGuided
    ? LIVE_UAT_SCENARIO_GUIDANCE
    : LIVE_UAT_NORMAL_IDEATION_GUIDANCE;

  const anthropic = getAnthropicClient();
  const system = [
    "You are the tropiAd ideation agent running a controlled Live UAT.",
    "Use the brand voice and the trend brief.",
    "Exercise the normal tropiAd creative brief + production pipeline (not a synthetic imitation).",
    `You MUST call the ${SUBMIT_TOOL} tool with exactly ${conceptCount} Image concepts.`,
    "Do not return free-form markdown. Prefer the tool call.",
    guidance,
    "",
    `Brand tone: ${params.brand.tone}`,
    `Audience: ${params.brand.target_audience}`,
    `USP: ${params.brand.unique_selling_point ?? ""}`,
    `Content mix guidance — Promotional: ${params.brand.promotional_pct}%, Educational: ${params.brand.educational_pct}%, Engagement: ${params.brand.engagement_pct}%`,
  ].join("\n");

  const user = [
    "Trend brief angles:",
    ...params.trendBrief.angles.map(
      (a, i) => `${i + 1}. ${a.angle} — ${a.why_now}`
    ),
    "",
    profile.scenarioGuided
      ? `Call ${SUBMIT_TOOL} now with the five scenario-aligned Image concepts.`
      : `Call ${SUBMIT_TOOL} now with exactly ${conceptCount} Image concepts chosen for the marketing objectives above.`,
  ].join("\n");

  const response = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 8192,
    system,
    tools: [buildConceptTool(conceptCount)],
    tool_choice: { type: "tool", name: SUBMIT_TOOL },
    messages: [{ role: "user", content: user }],
  });

  saveLiveUatRawArtifact({
    stage: "ideation",
    payload: {
      id: response.id,
      stop_reason: response.stop_reason,
      usage: response.usage,
      content: response.content,
      text: getAnthropicTextBlocks(response.content),
    },
    meta: {
      companyId: params.companyId,
      budgetKey,
      model: CLAUDE_MODEL,
      profile: profile.id,
      conceptCount,
    },
  });

  if (response.usage) {
    await logCostEvent({
      companyId: params.companyId,
      runId: null,
      provider: "claude",
      model: CLAUDE_MODEL,
      stepName:
        budgetKey === "claude_retry"
          ? "live_uat_ideation_retry"
          : "live_uat_ideation",
      estimatedCostUsd: estimateClaudeCost(
        response.usage.input_tokens,
        response.usage.output_tokens
      ),
    });
  }

  if (response.stop_reason === "max_tokens") {
    throw new StructuredJsonError(
      "Live UAT ideation response was truncated (stop_reason=max_tokens). Incomplete marketing data rejected.",
      { truncated: true }
    );
  }

  const toolInput = getAnthropicToolInput(response.content, SUBMIT_TOOL);
  if (toolInput && typeof toolInput === "object") {
    const concepts = (toolInput as { concepts?: unknown[] }).concepts;
    if (!Array.isArray(concepts)) {
      throw new Error("Structured tool result missing concepts array.");
    }
    return mapConcepts(concepts, conceptCount);
  }

  const text = getAnthropicTextBlocks(response.content);
  if (!text) {
    throw new Error(
      "Claude returned no tool result and no text for Live UAT ideation."
    );
  }

  const extracted = parseStructuredJson<unknown[]>(text, { expectArray: true });
  if (extracted.truncated) {
    throw new StructuredJsonError(
      "Live UAT ideation JSON appears truncated after extraction; refusing incomplete marketing data.",
      { truncated: true, raw: text }
    );
  }
  return mapConcepts(extracted.value, conceptCount);
}

export async function persistLiveUatConcepts(params: {
  companyId: string;
  concepts: LiveUatConcept[];
  featuredProductIds: Array<string | null>;
}): Promise<string[]> {
  const admin = createAdminClient();
  const ids: string[] = [];

  for (let i = 0; i < params.concepts.length; i += 1) {
    const concept = params.concepts[i];
    const brief = concept.creative_brief;
    const { data, error } = await admin
      .from("posts")
      .insert({
        company_id: params.companyId,
        platform: concept.platform || "Instagram",
        content_type: "Image",
        content_category: concept.content_category,
        concept: concept.concept,
        hashtags: [],
        run_id: null,
        gate1_status: "pending",
        gate2_status: "pending",
        pipeline_stage: "live_uat",
        suggested_time_tag: concept.suggested_time_tag,
        featured_product_id: params.featuredProductIds[i] ?? null,
        creative_brief: brief,
        production_mode: brief?.production_mode ?? null,
        creative_style: brief?.creative_style ?? null,
        aspect_ratio: brief?.aspect_ratio ?? "1:1",
      })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(error?.message ?? "Failed to persist Live UAT concept.");
    }
    ids.push(data.id);
  }

  return ids;
}
