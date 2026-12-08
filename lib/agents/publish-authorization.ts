import type { Post } from "@/lib/supabase/types";

export type PublicationAuthorizationStatus =
  | "none"
  | "authorized"
  | "scheduled"
  | "published";

type PublishAuthFields = Pick<
  Post,
  | "gate2_status"
  | "pipeline_stage"
  | "scheduled_at"
  | "zernio_post_id"
  | "published_at"
> & {
  publish_authorized_at?: string | null;
  publish_authorized_by?: string | null;
  publication_authorization_status?: string | null;
};

function hasDurableAuthorization(post: PublishAuthFields): boolean {
  if (post.publish_authorized_at && String(post.publish_authorized_at).trim()) {
    return true;
  }
  const status = (post.publication_authorization_status ?? "").toLowerCase();
  return status === "authorized" || status === "scheduled" || status === "published";
}

/**
 * Publication is explicitly authorized only when Gate 2 is approved AND
 * durable authorization metadata is present (preferred) OR, as transitional
 * fallback before migration, scheduled_at was set by Authorize/Schedule.
 *
 * Creative approval alone (gate2 approved + scheduled_at null) is NOT enough.
 */
export function isPublishAuthorized(post: PublishAuthFields): boolean {
  if (post.pipeline_stage === "published" || post.zernio_post_id) {
    return true;
  }

  if (post.gate2_status !== "approved") {
    return false;
  }

  if (hasDurableAuthorization(post)) {
    return true;
  }

  // Transitional fallback until publish_authorized_* columns are applied.
  return post.scheduled_at != null && String(post.scheduled_at).trim() !== "";
}

/** Creative approved, not yet authorized to publish (and not published). */
export function isApprovedAwaitingPublish(post: PublishAuthFields): boolean {
  if (post.pipeline_stage === "published" || post.zernio_post_id) {
    return false;
  }
  if (post.pipeline_stage !== "ready") {
    return false;
  }
  if (post.gate2_status !== "approved") {
    return false;
  }
  return !isPublishAuthorized(post);
}

/** Authorized to publish (scheduled) but not yet published. */
export function isAuthorizedPendingPublish(post: PublishAuthFields): boolean {
  if (post.pipeline_stage === "published" || post.zernio_post_id) {
    return false;
  }
  return isPublishAuthorized(post) && post.pipeline_stage === "ready";
}

export function buildPublicationAuthorizationUpdate(params: {
  userId: string;
  scheduledAt: string;
  status?: PublicationAuthorizationStatus;
}): {
  scheduled_at: string;
  publish_authorized_at: string;
  publish_authorized_by: string;
  publication_authorization_status: string;
  pipeline_stage: string;
  updated_at: string;
} {
  const now = new Date().toISOString();
  return {
    scheduled_at: params.scheduledAt,
    publish_authorized_at: now,
    publish_authorized_by: params.userId,
    publication_authorization_status: params.status ?? "authorized",
    pipeline_stage: "ready",
    updated_at: now,
  };
}
