import {
  DEFAULT_WORKSPACE_CAPABILITIES,
  type WorkspaceCapabilities,
} from "@/lib/content/capabilities";
import type { Post } from "@/lib/supabase/types";

/**
 * Human-readable production/error copy for the Content Workspace.
 * Technical detail stays available separately (drawer expandable section).
 * Capability flags must be passed from the server — do not read env here.
 */
export function getUserFacingErrorSummary(
  post: Post,
  capabilities: WorkspaceCapabilities = DEFAULT_WORKSPACE_CAPABILITIES
): string | null {
  const raw = (post.error_message ?? "").trim();
  if (!raw && post.pipeline_stage !== "failed") {
    return null;
  }

  const lower = raw.toLowerCase();
  const isVideo = post.content_type.trim().toLowerCase() === "video";

  if (
    isVideo &&
    (lower.includes("veo") ||
      lower.includes("model") && lower.includes("not found") ||
      lower.includes("retired") ||
      lower.includes("404"))
  ) {
    return capabilities.videoProductionEnabled
      ? "Video generation failed. Review details before retrying."
      : "Video production is unavailable. Archive or keep in history until video is re-enabled.";
  }

  if (lower.includes("fetch failed") || lower.includes("network") || lower.includes("econn")) {
    return "A temporary network error interrupted production.";
  }

  if (lower.includes("ambiguous") || lower.includes("unknown submission")) {
    return "Submission outcome is unclear. Reconcile before retrying to avoid duplicate charges.";
  }

  if (lower.includes("quota") || lower.includes("429") || lower.includes("rate limit")) {
    return "Provider quota was exceeded. Try again later.";
  }

  if (lower.includes("billing") || lower.includes("402") || lower.includes("payment")) {
    return "Provider billing blocked this generation.";
  }

  if (lower.includes("unauthorized") || lower.includes("401") || lower.includes("api key")) {
    return "Provider authentication failed.";
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return "Production timed out before completion.";
  }

  if (post.pipeline_stage === "failed" && !raw) {
    return "Production failed.";
  }

  if (!raw) {
    return null;
  }

  // Soften raw technical dumps for the card surface.
  if (raw.length > 140 || raw.includes("{") || raw.includes("TypeError")) {
    return "Production could not be completed. Open details for technical information.";
  }

  return raw;
}

export function getTechnicalErrorDetail(post: Post): string | null {
  const raw = (post.error_message ?? "").trim();
  return raw || null;
}
