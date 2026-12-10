// Server-only helper to attach the latest durable video_render_jobs record to
// workspace posts so cards, drawers, filters, and actions share ONE authoritative state.

import type { SupabaseClient } from "@supabase/supabase-js";

import { withSupabaseTransientRetry } from "@/lib/supabase/resilience";
import type { Post } from "@/lib/supabase/types";
import type {
  PostWithProductionState,
  VideoRenderJobSummary,
} from "@/lib/production/progress";

type RawVideoJobRow = {
  id: string;
  post_id: string;
  state: string | null;
  engine: string | null;
  lease_token: string | null;
  lease_expires_at: string | null;
  attempt_count: number | null;
  error_message: string | null;
  created_at: string | null;
  updated_at: string | null;
  metrics: Record<string, unknown> | null;
};

export function toVideoRenderJobSummary(
  row: RawVideoJobRow
): VideoRenderJobSummary {
  return {
    id: row.id,
    state: row.state ?? null,
    engine: row.engine ?? null,
    leaseToken: row.lease_token ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
    attemptCount: typeof row.attempt_count === "number" ? row.attempt_count : 0,
    errorMessage: row.error_message ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
    metrics: row.metrics ?? null,
  };
}

/**
 * Batch-load the latest `ads.video_render_jobs` row for all video posts and
 * attach it as `latest_video_job` without mutating DB schema.
 */
export async function attachLatestVideoJobsToPosts(
  admin: SupabaseClient,
  posts: Post[]
): Promise<PostWithProductionState[]> {
  const videoPostIds = posts
    .filter((p) => p.content_type.trim().toLowerCase() === "video")
    .map((p) => p.id);

  if (videoPostIds.length === 0) {
    return posts as PostWithProductionState[];
  }

  const { data, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .schema("ads")
        .from("video_render_jobs")
        .select(
          "id, post_id, state, engine, lease_token, lease_expires_at, attempt_count, error_message, created_at, updated_at, metrics"
        )
        .in("post_id", videoPostIds)
        .order("created_at", { ascending: false }),
    { label: "attachLatestVideoJobsToPosts" }
  );

  if (error) {
    console.warn(
      "[video-job-state] Failed to load latest video render jobs:",
      error.message
    );
    return posts as PostWithProductionState[];
  }

  const latestByPostId = new Map<string, VideoRenderJobSummary>();
  for (const raw of (data ?? []) as RawVideoJobRow[]) {
    if (!latestByPostId.has(raw.post_id)) {
      latestByPostId.set(raw.post_id, toVideoRenderJobSummary(raw));
    }
  }

  return posts.map((post) => {
    const job = latestByPostId.get(post.id) ?? null;
    if (!job) return post as PostWithProductionState;
    return {
      ...post,
      latest_video_job: job,
    };
  });
}
