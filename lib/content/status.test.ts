import { describe, expect, it } from "vitest";

import {
  deriveContentUxStatus,
  isActiveWorkspaceStatus,
} from "@/lib/content/status";
import type { Post } from "@/lib/supabase/types";

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    company_id: "company-1",
    platform: "instagram",
    content_type: "image",
    content_category: null,
    concept: "Battery promo",
    caption: null,
    hashtags: [],
    image_url: null,
    video_url: null,
    video_operation_id: null,
    branded_video_url: null,
    scheduled_at: null,
    suggested_time_tag: null,
    suggested_scheduled_at: null,
    published_at: null,
    zernio_post_id: null,
    run_id: null,
    gate1_status: "approved",
    gate2_status: "pending",
    gate1_reviewed_at: null,
    gate2_reviewed_at: null,
    edit_feedback: null,
    paperclip_job_id: null,
    pipeline_stage: "ideation",
    error_message: null,
    visual_prompt: null,
    media_provider: null,
    media_generation_attempts: 0,
    impressions: null,
    reach: null,
    engagement: null,
    clicks: null,
    analytics_pulled_at: null,
    featured_product_id: null,
    voice_over_script: null,
    overstock_recommendation_id: null,
    created_at: "2026-12-07T10:00:00.000Z",
    updated_at: "2026-12-07T10:00:00.000Z",
    ...overrides,
  } as Post;
}

describe("deriveContentUxStatus", () => {
  it("maps pending gate 1 to ideas", () => {
    expect(
      deriveContentUxStatus(makePost({ gate1_status: "pending" })).status
    ).toBe("ideas");
  });

  it("maps ready + gate 2 pending to ready_for_review", () => {
    expect(
      deriveContentUxStatus(makePost({ pipeline_stage: "ready" })).status
    ).toBe("ready_for_review");
  });

  it("treats a claim-only producing video as waiting, not generating", () => {
    expect(
      deriveContentUxStatus(
        makePost({
          content_type: "Video",
          pipeline_stage: "producing",
          video_operation_id: "claim:abc",
        })
      ).status
    ).toBe("waiting");
  });

  it("maps producing video with a provider operation to generating", () => {
    expect(
      deriveContentUxStatus(
        makePost({
          content_type: "Video",
          pipeline_stage: "producing",
          video_operation_id: "operations/123",
        })
      ).status
    ).toBe("generating");
  });

  it("maps producing image/carousel to generating", () => {
    expect(
      deriveContentUxStatus(
        makePost({ content_type: "Image", pipeline_stage: "producing" })
      ).status
    ).toBe("generating");
    expect(
      deriveContentUxStatus(
        makePost({ content_type: "Carousel", pipeline_stage: "producing" })
      ).status
    ).toBe("generating");
  });

  it("maps failed and ambiguous generation to needs_attention", () => {
    expect(
      deriveContentUxStatus(makePost({ pipeline_stage: "failed" })).status
    ).toBe("needs_attention");
    expect(
      deriveContentUxStatus(
        makePost({
          content_type: "Video",
          pipeline_stage: "producing",
          video_operation_id: "ambiguous:abc",
        })
      ).status
    ).toBe("needs_attention");
  });

  it("maps gate 1 / pipeline rejection to rejected (not needs_attention)", () => {
    expect(
      deriveContentUxStatus(
        makePost({ gate1_status: "rejected", pipeline_stage: "rejected" })
      ).status
    ).toBe("rejected");
    expect(
      deriveContentUxStatus(
        makePost({
          gate1_status: "approved",
          gate2_status: "rejected",
          pipeline_stage: "rejected",
        })
      ).status
    ).toBe("rejected");
  });

  it("keeps failed production as needs_attention", () => {
    expect(
      deriveContentUxStatus(
        makePost({
          gate1_status: "approved",
          pipeline_stage: "failed",
          error_message: "fetch failed",
        })
      ).status
    ).toBe("needs_attention");
  });

  it("maps edit_requested to changes_requested", () => {
    expect(
      deriveContentUxStatus(makePost({ gate2_status: "edit_requested" })).status
    ).toBe("changes_requested");
  });

  it("maps approved creative without authorization to approved", () => {
    expect(
      deriveContentUxStatus(
        makePost({ gate2_status: "approved", pipeline_stage: "ready" })
      ).status
    ).toBe("approved");
  });

  it("maps authorized creative to scheduled", () => {
    expect(
      deriveContentUxStatus(
        makePost({
          gate2_status: "approved",
          pipeline_stage: "ready",
          scheduled_at: "2026-12-10T14:00:00.000Z",
        })
      ).status
    ).toBe("scheduled");
  });

  it("maps published posts to published", () => {
    expect(
      deriveContentUxStatus(makePost({ pipeline_stage: "published" })).status
    ).toBe("published");
    expect(
      deriveContentUxStatus(makePost({ zernio_post_id: "z-1" })).status
    ).toBe("published");
  });

  it("archived takes precedence over every other status", () => {
    const archived = makePost({
      pipeline_stage: "published",
      archived_at: "2026-12-08T00:00:00.000Z",
    });
    expect(deriveContentUxStatus(archived).status).toBe("archived");
  });
});

describe("isActiveWorkspaceStatus", () => {
  it("excludes published, archived, and rejected from active workspace", () => {
    expect(isActiveWorkspaceStatus("ideas")).toBe(true);
    expect(isActiveWorkspaceStatus("scheduled")).toBe(true);
    expect(isActiveWorkspaceStatus("needs_attention")).toBe(true);
    expect(isActiveWorkspaceStatus("published")).toBe(false);
    expect(isActiveWorkspaceStatus("archived")).toBe(false);
    expect(isActiveWorkspaceStatus("rejected")).toBe(false);
  });
});
