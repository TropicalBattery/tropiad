import { describe, expect, it } from "vitest";

import type { WorkspaceCapabilities } from "@/lib/content/capabilities";
import {
  getAvailableActions,
  getNextActionLabel,
} from "@/lib/content/workspace";
import {
  isProgrammaticVideoRetryEligible,
  planWorkspaceRecovery,
  shouldShowWorkspaceRetry,
} from "@/lib/content/recovery";
import type { Post } from "@/lib/supabase/types";

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    id: "p1",
    company_id: "c1",
    platform: "instagram",
    content_type: "Image",
    content_category: null,
    concept: "x",
    caption: "caption",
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
    pipeline_stage: "failed",
    error_message: "Failed to update post: TypeError: fetch failed",
    visual_prompt: null,
    media_provider: null,
    media_generation_attempts: 1,
    impressions: null,
    reach: null,
    engagement: null,
    clicks: null,
    analytics_pulled_at: null,
    featured_product_id: null,
    voice_over_script: null,
    overstock_recommendation_id: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  } as Post;
}

const capsOff: WorkspaceCapabilities = {
  videoProductionEnabled: false,
  carouselProductionEnabled: false,
  showControlledUat: false,
};

const capsVideoOn: WorkspaceCapabilities = {
  videoProductionEnabled: true,
  carouselProductionEnabled: true,
  showControlledUat: true,
};

describe("planWorkspaceRecovery", () => {
  it("allows retry for temporary network failures on image posts", () => {
    const plan = planWorkspaceRecovery(makePost(), capsOff);
    expect(plan.action).toBe("retry");
    expect(shouldShowWorkspaceRetry(makePost(), capsOff)).toBe(true);
  });

  it("blocks retry for rejected historical content", () => {
    const post = makePost({
      gate1_status: "rejected",
      pipeline_stage: "rejected",
      error_message: null,
    });
    expect(planWorkspaceRecovery(post, capsOff).action).toBe("view_history");
    expect(shouldShowWorkspaceRetry(post, capsOff)).toBe(false);
  });

  it("blocks retry for retired video provider while video is disabled", () => {
    const post = makePost({
      content_type: "Video",
      error_message:
        'Video generation request failed: {"error":{"code":404,"message":"models/veo-3.1-generate-preview is not found"}}',
    });
    const plan = planWorkspaceRecovery(post, capsOff);
    expect(plan.action).toBe("archive");
    expect(plan.label).toBe("Archive");
    expect(shouldShowWorkspaceRetry(post, capsOff)).toBe(false);
  });

  it("keeps historical failed videos archive-only even when local V3 video is enabled", () => {
    const post = makePost({
      content_type: "Video",
      error_message: "Failed to update post: TypeError: fetch failed",
      media_provider: null,
      concept: "Ordinary historical video failure",
    });
    expect(isProgrammaticVideoRetryEligible(post)).toBe(false);
    const plan = planWorkspaceRecovery(post, capsVideoOn);
    expect(plan.action).toBe("archive");
    expect(plan.label).toBe("Archive");
    expect(shouldShowWorkspaceRetry(post, capsVideoOn)).toBe(false);
  });

  it("allows retry for controlled UAT / programmatic video when video is enabled", () => {
    const post = makePost({
      content_type: "Video",
      concept: "__PHASE24_VAL_UAT__ V3 educational motion",
      error_message: "Failed to update post: TypeError: fetch failed",
      media_provider: "programmatic-video-v3",
    });
    expect(isProgrammaticVideoRetryEligible(post)).toBe(true);
    const plan = planWorkspaceRecovery(post, capsVideoOn);
    expect(plan.action).toBe("retry");
    expect(plan.label).toBe("Retry failed stage");
  });

  it("blocks retry for ambiguous submission tokens", () => {
    const post = makePost({
      video_operation_id: "ambiguous:abc",
      error_message: null,
      pipeline_stage: "producing",
      content_type: "Video",
    });
    expect(planWorkspaceRecovery(post, capsVideoOn).action).toBe("none");
    expect(shouldShowWorkspaceRetry(post, capsVideoOn)).toBe(false);
  });
});

describe("hydration-consistent action labels", () => {
  it("renders identical primary labels for the same capabilities on server and client", () => {
    const historicalVideo = makePost({
      content_type: "Video",
      error_message: "Failed to update post: TypeError: fetch failed",
    });

    const serverCaps = capsVideoOn;
    const clientCaps = { ...capsVideoOn };

    const serverActions = getAvailableActions(historicalVideo, {
      canAuthorize: true,
      capabilities: serverCaps,
    });
    const clientActions = getAvailableActions(historicalVideo, {
      canAuthorize: true,
      capabilities: clientCaps,
    });

    expect(serverActions).toEqual(clientActions);
    expect(serverActions[0]).toBe("archive");

    const serverLabel =
      planWorkspaceRecovery(historicalVideo, serverCaps).label ??
      getNextActionLabel(historicalVideo, {
        canAuthorize: true,
        capabilities: serverCaps,
      });
    const clientLabel =
      planWorkspaceRecovery(historicalVideo, clientCaps).label ??
      getNextActionLabel(historicalVideo, {
        canAuthorize: true,
        capabilities: clientCaps,
      });

    expect(serverLabel).toBe("Archive");
    expect(clientLabel).toBe(serverLabel);
  });

  it("does not flip Archive ↔ Retry when env differs if capabilities are passed", () => {
    const historicalVideo = makePost({
      content_type: "Video",
      error_message: "Failed to update post: TypeError: fetch failed",
    });

    // Simulate SSR seeing video on and a naive client defaulting to off —
    // both must still agree when they use the SAME passed capabilities object.
    const shared = capsOff;
    expect(planWorkspaceRecovery(historicalVideo, shared).label).toBe("Archive");
    expect(
      getAvailableActions(historicalVideo, {
        canAuthorize: false,
        capabilities: shared,
      })
    ).toEqual(["archive"]);
  });
});
