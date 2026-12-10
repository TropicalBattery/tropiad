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

/**
 * Identify a UAT content_runs row (2099-* isolated weeks or trend_brief UAT flags).
 * Never misclassifies genuine production runs with real calendar week_start dates.
 */
export function isUatContentRun(run: {
  week_start?: string | null;
  trend_brief?: unknown;
}): boolean {
  if (typeof run.week_start === "string" && run.week_start >= "2099-01-01") {
    return true;
  }
  const brief =
    run.trend_brief && typeof run.trend_brief === "object"
      ? (run.trend_brief as Record<string, unknown>)
      : null;
  if (
    brief?.live_uat === true ||
    brief?.phase3_controlled_uat === true ||
    brief?.isolate_from_cron === true
  ) {
    return true;
  }
  return false;
}

/**
 * Filter content_runs for campaign selectors, campaign history, dashboard stats,
 * and Content Workspace visibility.
 * - Production (`showControlledUat = false`): excludes ALL UAT runs.
 * - Local controlled UAT (`showControlledUat = true`): preserves UAT runs alongside real runs.
 */
export function filterVisibleContentRuns<
  T extends { week_start?: string | null; trend_brief?: unknown }
>(runs: T[], options: { showControlledUat?: boolean } = {}): T[] {
  if (options.showControlledUat === true) {
    return runs;
  }
  return runs.filter((run) => !isUatContentRun(run));
}
