/**
 * Durable video_render_jobs helpers with lease_token atomic claim/renew/finish.
 * Soft-fails to null when the consolidated migration is not yet applied.
 */
import { randomUUID } from "crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  ProgrammaticVideoJobState,
  StoryboardV2,
} from "@/lib/video/programmatic/v2/types";

export type DbVideoRenderJobRow = {
  id: string;
  post_id: string;
  company_id: string;
  state: ProgrammaticVideoJobState;
  storyboard: StoryboardV2;
  output_storage_path: string | null;
  thumb_storage_path: string | null;
  error_message: string | null;
  metrics: Record<string, unknown> | null;
  attempt_count?: number;
  lease_expires_at?: string | null;
  lease_token?: string | null;
  engine?: string | null;
  created_at: string;
  updated_at: string;
};

export async function insertVideoRenderJob(
  admin: SupabaseClient,
  row: {
    postId: string;
    companyId: string;
    storyboard: StoryboardV2;
    engine?: string;
  }
): Promise<DbVideoRenderJobRow | null> {
  const { data, error } = await admin
    .schema("ads")
    .from("video_render_jobs")
    .insert({
      post_id: row.postId,
      company_id: row.companyId,
      state: "pending",
      storyboard: row.storyboard,
      engine: row.engine ?? "v3",
      attempt_count: 0,
      lease_expires_at: null,
      lease_token: null,
    })
    .select("*")
    .single();

  if (error) {
    return null;
  }
  return data as DbVideoRenderJobRow;
}

/**
 * Claim a pending job with a unique lease token.
 * Uses ads.claim_video_render_job for conditional update.
 */
export async function claimVideoRenderJob(
  admin: SupabaseClient,
  jobId: string,
  leaseSeconds = 180
): Promise<{ job: DbVideoRenderJobRow; leaseToken: string } | null> {
  const leaseToken = randomUUID();
  const { data, error } = await admin
    .schema("ads")
    .rpc("claim_video_render_job", {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_lease_seconds: leaseSeconds,
    });

  if (error || !data) {
    return null;
  }
  return { job: data as DbVideoRenderJobRow, leaseToken };
}

export async function renewVideoRenderJob(
  admin: SupabaseClient,
  jobId: string,
  leaseToken: string,
  leaseSeconds = 180
): Promise<DbVideoRenderJobRow | null> {
  const { data, error } = await admin
    .schema("ads")
    .rpc("renew_video_render_job", {
      p_job_id: jobId,
      p_lease_token: leaseToken,
      p_lease_seconds: leaseSeconds,
    });
  if (error || !data) return null;
  return data as DbVideoRenderJobRow;
}

export async function finishVideoRenderJob(
  admin: SupabaseClient,
  params: {
    jobId: string;
    leaseToken: string;
    state: ProgrammaticVideoJobState;
    outputStoragePath?: string | null;
    thumbStoragePath?: string | null;
    errorMessage?: string | null;
    metrics?: Record<string, unknown> | null;
  }
): Promise<DbVideoRenderJobRow | null> {
  const { data, error } = await admin
    .schema("ads")
    .rpc("finish_video_render_job", {
      p_job_id: params.jobId,
      p_lease_token: params.leaseToken,
      p_state: params.state,
      p_output_storage_path: params.outputStoragePath ?? null,
      p_thumb_storage_path: params.thumbStoragePath ?? null,
      p_error_message: params.errorMessage ?? null,
      p_metrics: params.metrics ?? null,
    });
  if (error || !data) return null;
  return data as DbVideoRenderJobRow;
}

export async function persistPostStoryboard(
  admin: SupabaseClient,
  postId: string,
  storyboard: StoryboardV2
): Promise<void> {
  await admin
    .schema("ads")
    .from("posts")
    .update({
      video_storyboard: storyboard,
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId);
}

export async function attachVideoOutputsToPost(
  admin: SupabaseClient,
  postId: string,
  params: {
    videoUrl: string;
    thumbUrl: string;
    mediaProvider?: string;
  }
): Promise<void> {
  await admin
    .schema("ads")
    .from("posts")
    .update({
      video_url: params.videoUrl,
      image_url: params.thumbUrl,
      media_provider: params.mediaProvider ?? "programmatic-video-v3",
      pipeline_stage: "ready",
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId);
}
