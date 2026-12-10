import {
  LIVE_UAT_MARKERS,
  getActiveLiveUatProfile,
  LIVE_UAT_MARKER_PHASE23,
} from "@/lib/live-uat/constants";

export function isLiveUatConcept(concept: string | null | undefined): boolean {
  if (typeof concept !== "string") return false;
  return LIVE_UAT_MARKERS.some((marker) => concept.includes(marker));
}

export function isPhase23LiveUatConcept(
  concept: string | null | undefined
): boolean {
  return (
    typeof concept === "string" && concept.includes(LIVE_UAT_MARKER_PHASE23)
  );
}

export function isLiveUatPost(post: {
  concept?: string | null;
  pipeline_stage?: string | null;
}): boolean {
  if (isLiveUatConcept(post.concept)) return true;
  return post.pipeline_stage === "live_uat";
}

export function withLiveUatMarker(concept: string): string {
  const marker = getActiveLiveUatProfile().marker;
  for (const known of LIVE_UAT_MARKERS) {
    if (concept.includes(known)) {
      return concept.replaceAll(known, "").trim().length
        ? `${marker} ${concept.replaceAll(known, "").trim()}`
        : marker;
    }
  }
  return `${marker} ${concept}`.trim();
}

/**
 * Strip internal UAT markers from customer-facing copy / artwork text.
 * Backend isolation continues to use the raw concept with markers intact.
 */
export function stripInternalUatMarkers(
  text: string | null | undefined
): string {
  if (!text) return "";
  let cleaned = text;
  for (const marker of LIVE_UAT_MARKERS) {
    cleaned = cleaned.replaceAll(marker, " ");
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

/** Supabase filter fragment: exclude Live UAT from ordinary approval queues. */
export function liveUatExclusionFilter(): string {
  // Exclude every known Live UAT marker from production queues.
  return LIVE_UAT_MARKERS.map((m) => `concept.not.ilike.%${m}%`).join(",");
}

export function activeLiveUatConceptFilter(): string {
  return `%${getActiveLiveUatProfile().marker}%`;
}
