import type { TrendBrief, TrendBriefAngle } from "@/lib/agents/types";
import type { BrandConfig } from "@/lib/supabase/types";
import {
  formatIndustries,
  normalizeIndustries,
} from "@/lib/validations/brand-config-normalize";

/**
 * Brand-template trend brief used only when a paid Live UAT trend call
 * succeeded but the response was not persisted before a later-stage crash.
 * Explicitly marked fallback_used=true — not silent live research.
 */
export function buildFallbackBriefForLiveUat(brand: BrandConfig): TrendBrief {
  const industries = normalizeIndustries(brand.industry);
  const industry = industries[0] ?? "your industry";
  const usp = brand.unique_selling_point?.trim() || "your offering";
  const audience = brand.target_audience?.trim() || "your customers";
  const risk =
    "Live UAT recovery fallback — prior paid trend response was not persisted";

  const angles: TrendBriefAngle[] = [
    {
      angle: `Show a practical battery or power solution for ${audience}`,
      why_now: "Recovery brief so ideation can resume without a second trend charge.",
      suggested_content_type: "image",
      source_urls: [],
      confidence: "low",
      risk_notes: risk,
    },
    {
      angle: `Explain a clear benefit of ${usp}`,
      why_now: "Educational benefit framing remains useful when live angles are unavailable.",
      suggested_content_type: "image",
      source_urls: [],
      confidence: "low",
      risk_notes: risk,
    },
    {
      angle: `Answer a common question about ${industry}`,
      why_now: "FAQ angles reduce purchase friction when trend text is missing.",
      suggested_content_type: "image",
      source_urls: [],
      confidence: "low",
      risk_notes: risk,
    },
    {
      angle: `Highlight seasonal readiness for ${audience}`,
      why_now: "Seasonal readiness is a safe recovery angle for Caribbean battery retail.",
      suggested_content_type: "image",
      source_urls: [],
      confidence: "low",
      risk_notes: risk,
    },
    {
      angle: `Differentiate with ${usp}`,
      why_now: "Positioning posts reinforce brand when live research cannot be recovered.",
      suggested_content_type: "image",
      source_urls: [],
      confidence: "low",
      risk_notes: risk,
    },
  ];

  const brief: TrendBrief = {
    fallback_used: true,
    generated_at: new Date().toISOString(),
    industry: formatIndustries(brand.industry, "Unknown"),
    angles,
    raw_text: "",
  };
  brief.raw_text = angles
    .map((a, i) => `${i + 1}. ${a.angle} — ${a.why_now}`)
    .join("\n");
  return brief;
}
