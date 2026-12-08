// Server-only: do not import this module into client components.

import { createAdminClient } from "@/lib/supabase/admin";

export const COST_ESTIMATES = {
  claude_sonnet_per_1k_input_tokens: 0.003,
  claude_sonnet_per_1k_output_tokens: 0.015,
  flux_schnell_per_image: 0.003,
  /** Replicate list price for black-forest-labs/flux-kontext-pro. */
  flux_kontext_per_image: 0.04,
  veo_per_second: 0.1,
  template_composition_per_image: 0,
  protected_composition_per_image: 0,
} as const;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function estimateClaudeCost(
  inputTokens: number,
  outputTokens: number
): number {
  return (
    (inputTokens / 1000) * COST_ESTIMATES.claude_sonnet_per_1k_input_tokens +
    (outputTokens / 1000) * COST_ESTIMATES.claude_sonnet_per_1k_output_tokens
  );
}

export function estimateFluxCost(
  model: "flux-schnell" | "flux-kontext" = "flux-schnell"
): number {
  return model === "flux-kontext"
    ? COST_ESTIMATES.flux_kontext_per_image
    : COST_ESTIMATES.flux_schnell_per_image;
}

export function estimateCompositionCost(
  mode: "template_based" | "protected_product"
): number {
  return mode === "protected_product"
    ? COST_ESTIMATES.protected_composition_per_image
    : COST_ESTIMATES.template_composition_per_image;
}

export function estimateVeoCost(durationSeconds: number = 8): number {
  return durationSeconds * COST_ESTIMATES.veo_per_second;
}

type LogCostEventParams = {
  companyId: string;
  runId?: string | null;
  postId?: string | null;
  provider: "claude" | "flux" | "cloudflare" | "veo" | "zernio" | "composition";
  model?: string | null;
  stepName: string;
  estimatedCostUsd: number;
};

export async function logCostEvent(params: LogCostEventParams): Promise<void> {
  try {
    const admin = createAdminClient();
    // cost_events.post_id is uuid-typed; isolated harness ids must remain null.
    const postId = isUuid(params.postId) ? params.postId : null;
    const runId = isUuid(params.runId) ? params.runId : null;
    const { error } = await admin.from("cost_events").insert({
      company_id: params.companyId,
      run_id: runId,
      post_id: postId,
      provider: params.provider,
      model: params.model ?? null,
      step_name: params.stepName,
      estimated_cost_usd: params.estimatedCostUsd,
    });

    if (error) {
      console.warn(`[cost-tracking] Failed to log cost event: ${error.message}`);
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown cost logging error";
    console.warn(`[cost-tracking] Failed to log cost event: ${message}`);
  }
}
