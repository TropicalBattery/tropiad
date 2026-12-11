import { isAmbiguousGenerationToken } from "@/lib/agents/generation-tokens";
import { isRetryableProductionPost } from "@/lib/approvals/production-status";
import {
  DEFAULT_WORKSPACE_CAPABILITIES,
  type WorkspaceCapabilities,
} from "@/lib/content/capabilities";
import { deriveContentUxStatus } from "@/lib/content/status";
import { isLiveUatPost } from "@/lib/live-uat/isolation";
import {
  evaluateVideoJobLease,
  type PostWithProductionState,
} from "@/lib/production/progress";

export type RecoveryAction =
  | "retry"
  | "resume"
  | "edit_headline"
  | "archive"
  | "view_history"
  | "none";

export type RecoveryPlan = {
  action: RecoveryAction;
  label: string | null;
  reason: string;
};

/**
 * True when production failed because the artwork headline could not fit at a
 * readable font size without truncation. Operator should edit the artwork
 * headline and resume without regenerating the concept, caption, or visual assets.
 */
export function isHeadlineRevisionRequired(
  post: Pick<PostWithProductionState, "pipeline_stage" | "error_message"> & {
    error_code?: string | null;
  }
): boolean {
  if (post.pipeline_stage !== "failed") return false;
  const msg = (post.error_message ?? "").toLowerCase();
  return (
    msg.includes("headline cannot fit") ||
    msg.includes("headline_truncated") ||
    msg.includes("truncating with ellipses")
  );
}

/**
 * Programmatic V3 / Cinematic video retry is allowed only for posts that already
 * carry a V3/cinematic storyboard/provider/job, or Live UAT markers under an
 * enabled video path. Historical Veo-era failures stay archive-only.
 */
export function isProgrammaticVideoRetryEligible(
  post: PostWithProductionState
): boolean {
  const provider =
    typeof post.media_provider === "string"
      ? post.media_provider.toLowerCase()
      : "";
  if (
    provider.includes("programmatic-video") ||
    provider.includes("cinematic-kie")
  ) {
    return true;
  }
  if (post.latest_video_job?.engine === "cinematic-kie") {
    return true;
  }
  const storyboard = (post as { video_storyboard?: unknown }).video_storyboard;
  if (storyboard && typeof storyboard === "object") {
    return true;
  }
  return isLiveUatPost(post);
}

/**
 * Decide whether Retry or Resume should appear for a post.
 *
 * CRITICAL: Resume production is NEVER returned when production is genuinely
 * active (`generating` or a video render job holding a valid lease).
 */
export function planWorkspaceRecovery(
  post: PostWithProductionState,
  capabilities: WorkspaceCapabilities = DEFAULT_WORKSPACE_CAPABILITIES,
  nowMs = Date.now()
): RecoveryPlan {
  const ux = deriveContentUxStatus(post, nowMs);
  const status = ux.status;

  if (status === "rejected" || status === "archived" || status === "published") {
    return {
      action: status === "rejected" ? "view_history" : "none",
      label: null,
      reason: "Historical content — archive or view only; do not regenerate automatically.",
    };
  }

  // Never offer Resume production while production is actively executing.
  if (status === "generating") {
    return {
      action: "none",
      label: null,
      reason: "Production is actively running.",
    };
  }

  // Also check explicit video render job lease validity directly.
  if (post.latest_video_job) {
    const lease = evaluateVideoJobLease(post.latest_video_job, nowMs);
    if (lease.hasValidLease || lease.isQueuedFresh) {
      return {
        action: "none",
        label: null,
        reason: lease.hasValidLease
          ? "Active video worker holds a valid lease."
          : "Video job is freshly queued for pickup.",
      };
    }
    if (lease.isAbandoned) {
      return {
        action: "resume",
        label: "Resume production",
        reason:
          "Video render job lease expired before completion. Resume continues from the last persisted checkpoint without recreating completed assets.",
      };
    }
  }

  // Approved but genuinely stalled (not freshly queued, not actively generating).
  if (status === "waiting" && ux.stalled) {
    return {
      action: "resume",
      label: "Resume production",
      reason:
        "Approved creative is stalled before caption/visual completed. Resume uses the existing campaign advance path — do not enqueue a duplicate render.",
    };
  }

  if (status !== "needs_attention") {
    return { action: "none", label: null, reason: "No recovery action required." };
  }

  if (isAmbiguousGenerationToken(post.video_operation_id)) {
    return {
      action: "none",
      label: null,
      reason:
        "Unknown provider submission — reconcile the prior job before any retry.",
    };
  }

  const type = post.content_type.trim().toLowerCase();
  const err = (
    post.latest_video_job?.errorMessage ??
    post.error_message ??
    ""
  ).toLowerCase();

  if (type === "video") {
    const retired =
      err.includes("veo") ||
      (err.includes("model") && err.includes("not found")) ||
      err.includes("retired") ||
      err.includes("404");
    const videoPathOpen =
      capabilities.videoProductionEnabled &&
      isProgrammaticVideoRetryEligible(post);
    if (!videoPathOpen || retired) {
      return {
        action: "archive",
        label: "Archive",
        reason:
          "Video provider is unavailable for this record. Retry is disabled until a working video path applies to this post.",
      };
    }
  }

  if (type === "carousel" && !capabilities.carouselProductionEnabled) {
    return {
      action: "archive",
      label: "Archive",
      reason: "Carousel production is disabled. Enable the flag before retrying.",
    };
  }

  if (!isRetryableProductionPost(post)) {
    return {
      action: "archive",
      label: "Archive",
      reason: "This failure is not safely retryable from the workspace.",
    };
  }

  // Artwork headline exceeded readable layout capacity — allow editing the headline
  // and resuming production using existing assets instead of blind retry.
  if (isHeadlineRevisionRequired(post)) {
    return {
      action: "edit_headline",
      label: "Edit headline & resume",
      reason:
        "The artwork headline could not fit at a readable size. Edit the artwork headline to resume rendering using existing assets without regenerating the concept or caption.",
    };
  }

  // Interrupted caption/network failures with no media yet → retry failed stage.
  if (err.includes("fetch failed") || err.includes("network") || err.includes("timeout")) {
    return {
      action: "retry",
      label: "Retry failed stage",
      reason: "Temporary failure — safe to retry the failed stage.",
    };
  }

  // Video with raw video_url but failed branding → resume branding only (handled by retry API).
  if (type === "video" && post.video_url && !post.branded_video_url) {
    return {
      action: "resume",
      label: "Resume",
      reason: "Source video exists — resume branding without re-generating.",
    };
  }

  return {
    action: "retry",
    label: "Retry production",
    reason: "Failed production appears recoverable.",
  };
}

export function shouldShowWorkspaceRetry(
  post: PostWithProductionState,
  capabilities: WorkspaceCapabilities = DEFAULT_WORKSPACE_CAPABILITIES
): boolean {
  const plan = planWorkspaceRecovery(post, capabilities);
  return (
    plan.action === "retry" ||
    plan.action === "resume" ||
    plan.action === "edit_headline"
  );
}
