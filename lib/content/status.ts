import {
  isApprovedAwaitingPublish,
  isAuthorizedPendingPublish,
} from "@/lib/agents/publish-authorization";
import { isAmbiguousGenerationToken } from "@/lib/agents/generation-tokens";
import { isDemoMode } from "@/lib/api/demo-mode";
import {
  evaluateVideoJobLease,
  type PostWithProductionState,
} from "@/lib/production/progress";
import type { Post } from "@/lib/supabase/types";

/**
 * Canonical user-facing content status — single derivation for API, UI, badges.
 * Exactly one primary status per post.
 *
 * For video content, the persisted `latest_video_job` and its lease checkpoints
 * take precedence over generic `post.pipeline_stage`.
 *
 * Precedence (high → low):
 * archived → published → rejected → ideas → changes → held → failure → scheduled →
 * approved → ready → generating (In production) → waiting (Queued / Production stalled)
 */
export type ContentUxStatus =
  | "ideas"
  | "waiting"
  | "generating"
  | "ready_for_review"
  | "needs_attention"
  | "changes_requested"
  | "approved"
  | "scheduled"
  | "published"
  | "rejected"
  | "archived";

export type ContentUxStatusView = {
  status: ContentUxStatus;
  label: string;
  description: string;
  tone: "neutral" | "progress" | "success" | "warning" | "danger";
  /** True only when production is genuinely interrupted/abandoned (eligible for Resume production). */
  stalled?: boolean;
};

const LABELS: Record<ContentUxStatus, ContentUxStatusView> = {
  ideas: {
    status: "ideas",
    label: "Idea",
    description: "Concept awaiting approval.",
    tone: "neutral",
  },
  waiting: {
    status: "waiting",
    label: "Queued",
    description: isDemoMode()
      ? "Queued — automation is paused in demo mode."
      : "Approved and queued for production.",
    tone: "warning",
  },
  generating: {
    status: "generating",
    label: "In production",
    description: "Actively producing media.",
    tone: "progress",
  },
  ready_for_review: {
    status: "ready_for_review",
    label: "Ready for review",
    description: "Creative is ready for marketing review.",
    tone: "success",
  },
  needs_attention: {
    status: "needs_attention",
    label: "Failed",
    description: "Production failed and requires review or retry.",
    tone: "danger",
  },
  changes_requested: {
    status: "changes_requested",
    label: "Changes requested",
    description: "Edits were requested on the creative.",
    tone: "warning",
  },
  approved: {
    status: "approved",
    label: "Approved",
    description: "Creative approved — publication not yet authorized.",
    tone: "success",
  },
  scheduled: {
    status: "scheduled",
    label: "Scheduled",
    description: "Publication authorized and scheduled.",
    tone: "progress",
  },
  published: {
    status: "published",
    label: "Published",
    description: "Live on social channels.",
    tone: "success",
  },
  rejected: {
    status: "rejected",
    label: "Rejected",
    description: "Historical rejected or expired content.",
    tone: "neutral",
  },
  archived: {
    status: "archived",
    label: "Archived",
    description: "Hidden from active workspace.",
    tone: "neutral",
  },
};

const STALLED_VIEW: ContentUxStatusView = {
  status: "waiting",
  label: "Production stalled",
  description:
    "Production was interrupted or lost its active worker lease — resume from the last checkpoint.",
  tone: "warning",
  stalled: true,
};

const STALL_AFTER_MS = 90_000;

function isArchived(post: Post): boolean {
  const anyPost = post as Post & { archived_at?: string | null };
  return Boolean(anyPost.archived_at);
}

export function isRejectedContent(post: Post): boolean {
  return (
    post.pipeline_stage === "rejected" ||
    post.gate1_status === "rejected" ||
    post.gate2_status === "rejected"
  );
}

function isQueuedTooLongWithoutProgress(post: Post, nowMs: number): boolean {
  if (post.gate1_status !== "approved") return false;
  if (post.image_url || post.video_url || post.branded_video_url) return false;
  const anchor = post.gate1_reviewed_at || post.updated_at;
  if (!anchor) return false;
  const anchorMs = Date.parse(anchor);
  if (Number.isNaN(anchorMs)) return false;
  return nowMs - anchorMs >= STALL_AFTER_MS;
}

export function deriveContentUxStatus(
  post: PostWithProductionState,
  nowMs = Date.now()
): ContentUxStatusView {
  if (isArchived(post)) {
    return LABELS.archived;
  }

  if (post.pipeline_stage === "published" || post.zernio_post_id) {
    return LABELS.published;
  }

  // Rejected / expired history must never fall through into needs_attention.
  if (isRejectedContent(post)) {
    return LABELS.rejected;
  }

  if (post.gate1_status === "pending") {
    return LABELS.ideas;
  }

  if (post.gate2_status === "edit_requested" || post.pipeline_stage === "copywriting") {
    return LABELS.changes_requested;
  }

  if (post.offer_validation_status === "held") {
    return {
      ...LABELS.needs_attention,
      label: "On hold",
      description:
        post.offer_validation_reason ??
        "Content placed on hold after inventory, freshness, or promotion validation.",
    };
  }

  if (isAuthorizedPendingPublish(post as Post & { published_at: string | null })) {
    return LABELS.scheduled;
  }

  if (isApprovedAwaitingPublish(post)) {
    return LABELS.approved;
  }

  // Authoritative video render job state takes precedence over generic post.pipeline_stage
  // whenever a video post has a persisted render job record.
  const contentType = post.content_type.trim().toLowerCase();
  const videoJob =
    contentType === "video" ? post.latest_video_job ?? null : null;

  if (videoJob) {
    const jobState = (videoJob.state ?? "").trim().toLowerCase();
    const lease = evaluateVideoJobLease(videoJob, nowMs, STALL_AFTER_MS);

    if (jobState === "ready") {
      if (post.gate2_status === "pending") {
        return LABELS.ready_for_review;
      }
    }

    if (jobState === "failed") {
      return LABELS.needs_attention;
    }

    if (lease.hasValidLease) {
      return LABELS.generating;
    }

    if (lease.isQueuedFresh) {
      return LABELS.waiting;
    }

    if (lease.isAbandoned) {
      return STALLED_VIEW;
    }
  }

  if (
    post.pipeline_stage === "failed" ||
    post.pipeline_stage === "awaiting_connection" ||
    isAmbiguousGenerationToken(post.video_operation_id)
  ) {
    return LABELS.needs_attention;
  }

  if (post.gate2_status === "pending" && post.pipeline_stage === "ready") {
    return LABELS.ready_for_review;
  }

  if (post.pipeline_stage === "producing") {
    if (contentType === "video") {
      if (post.media_provider === "cinematic-kie") {
        return LABELS.generating;
      }
      if (
        !post.video_operation_id ||
        post.video_operation_id.startsWith("claim:")
      ) {
        return isQueuedTooLongWithoutProgress(post, nowMs)
          ? STALLED_VIEW
          : LABELS.waiting;
      }
      return LABELS.generating;
    }
    return LABELS.generating;
  }

  if (
    post.pipeline_stage === "ideation" ||
    post.pipeline_stage === "visual"
  ) {
    if (
      !isDemoMode() &&
      !post.caption &&
      isQueuedTooLongWithoutProgress(post, nowMs)
    ) {
      return STALLED_VIEW;
    }
    return LABELS.waiting;
  }

  return LABELS.waiting;
}

/** Active workspace excludes published, archived, and historical rejected. */
export function isActiveWorkspaceStatus(status: ContentUxStatus): boolean {
  return (
    status !== "published" &&
    status !== "archived" &&
    status !== "rejected"
  );
}

export const CONTENT_UX_STATUS_ORDER: ContentUxStatus[] = [
  "ideas",
  "waiting",
  "generating",
  "ready_for_review",
  "needs_attention",
  "changes_requested",
  "approved",
  "scheduled",
  "published",
  "rejected",
  "archived",
];

/** Statuses always shown in the workspace chip rail (including zero counts). */
export const WORKSPACE_PRIMARY_STATUS_CHIPS: ContentUxStatus[] = [
  "ideas",
  "waiting",
  "generating",
  "ready_for_review",
  "needs_attention",
  "changes_requested",
  "approved",
  "scheduled",
];

export const WORKSPACE_HISTORY_STATUS_CHIPS: ContentUxStatus[] = [
  "published",
  "rejected",
  "archived",
];
