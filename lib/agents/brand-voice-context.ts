import type { BrandConfig } from "@/lib/supabase/types";

export const BRAND_VOICE_DOC_GUIDANCE_MAX_CHARS = 2000;

export const BRAND_VOICE_DOC_PRECEDENCE_LINE =
  "If the brand voice document guidance conflicts with the Tone or Topics to avoid, the Tone and Topics to avoid take precedence.";

type BrandVoiceDocGuidanceFields = Pick<
  BrandConfig,
  "brand_voice_doc_summary" | "brand_voice_doc_summary_status" | "brand_voice_doc_filename"
>;

function truncateGuidance(summary: string): string {
  if (summary.length <= BRAND_VOICE_DOC_GUIDANCE_MAX_CHARS) {
    return summary;
  }
  const cut = summary.slice(0, BRAND_VOICE_DOC_GUIDANCE_MAX_CHARS);
  const lastBreak = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
  return `${(lastBreak > 0 ? cut.slice(0, lastBreak) : cut).trimEnd()}…`;
}

/**
 * Prompt block for the Claude summary of the uploaded brand voice document.
 * Null unless the summary exists and its status is 'ready'.
 */
export function buildBrandVoiceDocGuidance(brand: BrandVoiceDocGuidanceFields): string | null {
  const summary = brand.brand_voice_doc_summary?.trim();
  if (brand.brand_voice_doc_summary_status !== "ready" || !summary) {
    return null;
  }
  const source = brand.brand_voice_doc_filename?.trim() || "brand voice document";
  return `Brand voice document guidance (from uploaded ${source}):\n${truncateGuidance(summary)}`;
}

/**
 * Shared brand-voice prompt context.
 * Until structured Brand Voice profiles are activated, this uses the existing
 * brand_configs voice fields. A future active profile can replace the body
 * without changing callers.
 */
export function buildBrandVoiceContext(
  brand: Pick<
    BrandConfig,
    | "brand_voice_doc"
    | "tone"
    | "unique_selling_point"
    | "topics_to_avoid"
    | "brand_voice_doc_summary"
    | "brand_voice_doc_summary_status"
    | "brand_voice_doc_filename"
  >
): string {
  const avoidTopics =
    brand.topics_to_avoid.length > 0
      ? brand.topics_to_avoid.join(", ")
      : "None specified";
  const docGuidance = buildBrandVoiceDocGuidance(brand);

  return [
    "Brand voice foundation:",
    brand.brand_voice_doc ?? brand.unique_selling_point,
    ...(docGuidance ? ["", docGuidance] : []),
    "",
    `Tone: ${brand.tone}`,
    `Topics to avoid: ${avoidTopics}`,
    ...(docGuidance ? [BRAND_VOICE_DOC_PRECEDENCE_LINE] : []),
  ].join("\n");
}
