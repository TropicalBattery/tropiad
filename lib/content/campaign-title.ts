import { isLiveUatConcept } from "@/lib/live-uat/isolation";
import { stripTechnicalResolveWarnings } from "@/lib/products/photo-readiness";
import type { Post } from "@/lib/supabase/types";

const NOISE_LINE =
  /^(FEATURE_PRODUCT:|HASHTAGS?:|CTA:|PLATFORM:|CONTENT_TYPE:|CATEGORY:|VISUAL:|PROMPT:)/i;

/**
 * Derive a concise customer-facing campaign title from concept/caption.
 * Strips UAT markers, agent metadata lines, and long brief noise.
 */
export function deriveCampaignTitle(
  post: Pick<Post, "concept" | "caption"> &
    Partial<Pick<Post, "content_type">>,
  maxLength = 64
): string {
  const raw = [post.concept, post.caption]
    .map((value) => value?.trim())
    .find((value): value is string => Boolean(value));

  if (!raw) {
    const type = (post.content_type ?? "content").trim() || "content";
    return `Untitled ${type.toLowerCase()}`;
  }

  let text = stripTechnicalResolveWarnings(raw);
  if (isLiveUatConcept(text)) {
    text = text.replace(/__PHASE2[34]_[A-Z0-9_]+__/g, " ").trim();
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line && !NOISE_LINE.test(line));

  let candidate = lines[0] ?? text.replace(/\s+/g, " ").trim();
  // Prefer the first sentence-like clause when the line is a long brief.
  const sentence = candidate.split(/(?<=[.!?])\s+/)[0]?.trim() || candidate;
  if (sentence.length >= 12 && sentence.length <= maxLength + 20) {
    candidate = sentence;
  }

  candidate = candidate
    .replace(/^[#*\-\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!candidate) {
    return "Untitled content";
  }

  if (candidate.length <= maxLength) {
    return candidate;
  }

  const sliced = candidate.slice(0, maxLength - 1);
  const neat = sliced.replace(/\s+\S*$/, "").trimEnd() || sliced.trimEnd();
  return `${neat}…`;
}
