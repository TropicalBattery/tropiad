/**
 * Pure generation-token helpers (no server/db imports) so client-safe modules
 * such as lib/content/status.ts can use them.
 */

/** Durable claim marker stored in video_operation_id before provider submit. */
export const GENERATION_CLAIM_PREFIX = "claim:";
/** Ambiguous submission — must not auto-retry paid provider. */
export const GENERATION_AMBIGUOUS_PREFIX = "ambiguous:";

export function isGenerationClaimToken(
  value: string | null | undefined
): boolean {
  return Boolean(value && value.startsWith(GENERATION_CLAIM_PREFIX));
}

export function isAmbiguousGenerationToken(
  value: string | null | undefined
): boolean {
  return Boolean(value && value.startsWith(GENERATION_AMBIGUOUS_PREFIX));
}
