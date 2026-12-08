import {
  isApprovedAwaitingPublish,
  isAuthorizedPendingPublish,
} from "@/lib/agents/publish-authorization";
import { isAmbiguousGenerationToken } from "@/lib/agents/generation-tokens";
import { isDemoMode } from "@/lib/api/demo-mode";
import type { Post } from "@/lib/supabase/types";

/**
 * Canonical user-facing content status — single derivation for API, UI, badges.
 * Exactly one primary status per post.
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
  | "archived";

export type ContentUxStatusView = {
  status: ContentUxStatus;
  label: string;
  description: string;
  tone: "neutral" | "progress" | "success" | "warning" | "danger";
};

const LABELS: Record<ContentUxStatus, ContentUxStatusView> = {
  ideas: {
    status: "ideas",
    label: "Ideas",
    description: "Concept awaiting approval.",
    tone: "neutral",
  },
  waiting: {
    status: "waiting",
    label: "Waiting",
    description: isDemoMode()
      ? "Waiting — automation is paused in demo mode."
      : "Queued for the next production step.",
    tone: "warning",
  },
  generating: {
    status: "generating",
    label: "Generating",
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
    label: "Needs attention",
    description: "Production failed or requires recovery.",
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
  archived: {
    status: "archived",
    label: "Archived",
    description: "Hidden from active workspace.",
    tone: "neutral",
  },
};

function isArchived(post: Post): boolean {
  const anyPost = post as Post & { archived_at?: string | null };
  return Boolean(anyPost.archived_at);
}

export function deriveContentUxStatus(post: Post): ContentUxStatusView {
  if (isArchived(post)) {
    return LABELS.archived;
  }

  if (post.pipeline_stage === "published" || post.zernio_post_id) {
    return LABELS.published;
  }

  if (post.pipeline_stage === "rejected" || post.gate1_status === "rejected") {
    return LABELS.needs_attention;
  }

  if (post.gate1_status === "pending") {
    return LABELS.ideas;
  }

  if (post.gate2_status === "edit_requested" || post.pipeline_stage === "copywriting") {
    return LABELS.changes_requested;
  }

  if (
    post.pipeline_stage === "failed" ||
    post.pipeline_stage === "awaiting_connection" ||
    isAmbiguousGenerationToken(post.video_operation_id)
  ) {
    return LABELS.needs_attention;
  }

  if (isAuthorizedPendingPublish(post as Post & { published_at: string | null })) {
    return LABELS.scheduled;
  }

  if (isApprovedAwaitingPublish(post)) {
    return LABELS.approved;
  }

  if (post.gate2_status === "pending" && post.pipeline_stage === "ready") {
    return LABELS.ready_for_review;
  }

  if (post.pipeline_stage === "producing") {
    const contentType = post.content_type.trim().toLowerCase();
    // Video claim-only / no real provider op → waiting (not actively generating)
    if (contentType === "video") {
      if (
        !post.video_operation_id ||
        post.video_operation_id.startsWith("claim:")
      ) {
        return LABELS.waiting;
      }
      return LABELS.generating;
    }
    // Image / carousel production in progress
    return LABELS.generating;
  }

  if (
    post.pipeline_stage === "ideation" ||
    post.pipeline_stage === "visual"
  ) {
    return LABELS.waiting;
  }

  return LABELS.waiting;
}

export function isActiveWorkspaceStatus(status: ContentUxStatus): boolean {
  return status !== "published" && status !== "archived";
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
  "archived",
];
