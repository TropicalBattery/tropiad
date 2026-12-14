import type { BrandConfig } from "@/lib/supabase/types";

/**
 * Shared brand-voice prompt context.
 * Until structured Brand Voice profiles are activated, this uses the existing
 * brand_configs voice fields. A future active profile can replace the body
 * without changing callers.
 */
export function buildBrandVoiceContext(
  brand: Pick<
    BrandConfig,
    "brand_voice_doc" | "tone" | "unique_selling_point" | "topics_to_avoid"
  >
): string {
  const avoidTopics =
    brand.topics_to_avoid.length > 0
      ? brand.topics_to_avoid.join(", ")
      : "None specified";

  return [
    "Brand voice foundation:",
    brand.brand_voice_doc ?? brand.unique_selling_point,
    "",
    `Tone: ${brand.tone}`,
    `Topics to avoid: ${avoidTopics}`,
  ].join("\n");
}
