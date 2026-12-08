import {
  GENERATION_AMBIGUOUS_PREFIX,
  GENERATION_CLAIM_PREFIX,
  isAmbiguousGenerationToken,
  isGenerationClaimToken,
} from "@/lib/agents/generation-tokens";
import { createAdminClient } from "@/lib/supabase/admin";

export {
  GENERATION_AMBIGUOUS_PREFIX,
  GENERATION_CLAIM_PREFIX,
  isAmbiguousGenerationToken,
  isGenerationClaimToken,
} from "@/lib/agents/generation-tokens";

export type GenerationOutcome =
  | "idle"
  | "claimed"
  | "submitted"
  | "rejected"
  | "ambiguous"
  | "interrupted"
  | "succeeded";

export function makeGenerationClaimToken(): string {
  return `${GENERATION_CLAIM_PREFIX}${crypto.randomUUID()}`;
}

export function makeAmbiguousGenerationToken(claimToken: string): string {
  const id = claimToken.startsWith(GENERATION_CLAIM_PREFIX)
    ? claimToken.slice(GENERATION_CLAIM_PREFIX.length)
    : claimToken;
  return `${GENERATION_AMBIGUOUS_PREFIX}${id}`;
}

/**
 * Atomically claim a post for paid/external generation.
 * Refuses when an ambiguous token is present (explicit retry must clear it).
 */
export async function claimPostForGeneration(params: {
  postId: string;
  companyId: string;
  fromStages: string[];
  claimToken: string;
}): Promise<{ claimed: true } | { claimed: false; reason: string }> {
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const { data: current } = await admin
    .from("posts")
    .select("video_operation_id, pipeline_stage")
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .maybeSingle();

  if (isAmbiguousGenerationToken(current?.video_operation_id)) {
    return {
      claimed: false,
      reason:
        "Previous generation submission outcome is unknown. Explicit clear/retry required to avoid duplicate charges.",
    };
  }

  if (
    current?.video_operation_id &&
    !isGenerationClaimToken(current.video_operation_id)
  ) {
    return {
      claimed: false,
      reason:
        "Provider operation already recorded for this post — resume polling instead of re-submitting.",
    };
  }

  const { data, error } = await admin
    .from("posts")
    .update({
      pipeline_stage: "producing",
      video_operation_id: params.claimToken,
      updated_at: now,
    })
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .in("pipeline_stage", params.fromStages)
    .is("video_operation_id", null)
    .select("id")
    .maybeSingle();

  if (error) {
    return { claimed: false, reason: error.message };
  }

  if (!data) {
    return {
      claimed: false,
      reason:
        "Could not claim generation — another request may already be in progress.",
    };
  }

  return { claimed: true };
}

export async function claimStillProduction(params: {
  postId: string;
  companyId: string;
  fromStages: string[];
}): Promise<{ claimed: true } | { claimed: false; reason: string }> {
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const { data, error } = await admin
    .from("posts")
    .update({
      pipeline_stage: "producing",
      updated_at: now,
    })
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .in("pipeline_stage", params.fromStages)
    .select("id, pipeline_stage")
    .maybeSingle();

  if (error) {
    return { claimed: false, reason: error.message };
  }

  if (!data) {
    return {
      claimed: false,
      reason:
        "Could not claim still production — post is no longer in a claimable stage.",
    };
  }

  return { claimed: true };
}

/** Confirmed provider rejection / local failure before submit — safe to clear claim. */
export async function releaseGenerationClaim(params: {
  postId: string;
  claimToken: string;
  pipelineStage: string;
  errorMessage?: string | null;
}): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from("posts")
    .update({
      video_operation_id: null,
      pipeline_stage: params.pipelineStage,
      error_message: params.errorMessage ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.postId)
    .eq("video_operation_id", params.claimToken);
}

/**
 * Mark claim as ambiguous (timeout / unknown). Does NOT clear the slot —
 * explicit retry must call clearAmbiguousGenerationClaim first.
 */
export async function markGenerationAmbiguous(params: {
  postId: string;
  claimToken: string;
  errorMessage: string;
}): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from("posts")
    .update({
      video_operation_id: makeAmbiguousGenerationToken(params.claimToken),
      pipeline_stage: "failed",
      error_message: params.errorMessage.slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.postId)
    .eq("video_operation_id", params.claimToken);
}

/** Explicit operator clear before a paid retry after ambiguous outcome. */
export async function clearAmbiguousGenerationClaim(params: {
  postId: string;
  companyId: string;
}): Promise<boolean> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("posts")
    .select("video_operation_id")
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .maybeSingle();

  if (!isAmbiguousGenerationToken(data?.video_operation_id)) {
    return false;
  }

  const { data: cleared } = await admin
    .from("posts")
    .update({
      video_operation_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .eq("video_operation_id", data!.video_operation_id!)
    .select("id")
    .maybeSingle();

  return Boolean(cleared);
}
