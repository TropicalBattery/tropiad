import { describe, expect, it } from "vitest";

import {
  partitionPostsByAudience,
  reconcileContentInventory,
  shouldAdvanceInProductionWorker,
} from "@/lib/content/reconcile";
import type { Post } from "@/lib/supabase/types";

function makePost(overrides: Partial<Post> & Pick<Post, "id" | "concept">): Post {
  return {
    company_id: "c1",
    platform: "instagram",
    content_type: "Image",
    content_category: "educational",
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
    pipeline_stage: "visual",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  } as Post;
}

describe("reconcileContentInventory", () => {
  it("separates raw DB inventory from production workspace active counts", () => {
    const posts = [
      makePost({ id: "p1", concept: "Island power", pipeline_stage: "failed" }),
      makePost({ id: "p2", concept: "Waiting battery tip", pipeline_stage: "visual" }),
      makePost({
        id: "p3",
        concept: "__PHASE23_LIVE_UAT__ coastal tip",
        pipeline_stage: "ready",
        gate2_status: "pending",
      }),
      makePost({
        id: "p4",
        concept: "__PHASE24_VAL_UAT__ validation",
        pipeline_stage: "ready",
        gate2_status: "pending",
      }),
      makePost({
        id: "p5",
        concept: "Rejected idea",
        pipeline_stage: "rejected",
        gate1_status: "rejected",
      }),
      makePost({
        id: "p6",
        concept: "Live published",
        pipeline_stage: "published",
        gate2_status: "approved",
        zernio_post_id: "z1",
      }),
    ];

    const report = reconcileContentInventory(posts);

    expect(report.rawTotal).toBe(6);
    expect(report.uatTotal).toBe(2);
    expect(report.productionFacingTotal).toBe(4);
    // Active excludes published + rejected (+ UAT already removed).
    expect(report.productionActive).toBe(2);
    expect(report.productionWorkspace.byStatus.needs_attention).toBe(1);
    expect(report.productionWorkspace.byStatus.waiting).toBe(1);
    expect(report.productionWorkspace.byStatus.rejected).toBe(1);
    expect(report.productionWorkspace.byStatus.published).toBe(1);
    // UAT ready rows must not appear as ready_for_review in production summary.
    expect(report.productionWorkspace.byStatus.ready_for_review).toBe(0);
  });

  it("keeps UAT out of production worker advancement", () => {
    const uat = makePost({
      id: "u1",
      concept: "__PHASE23_LIVE_UAT__ tip",
      pipeline_stage: "live_uat",
    });
    const archived = makePost({
      id: "a1",
      concept: "Old tip",
      pipeline_stage: "visual",
      archived_at: "2026-12-01T00:00:00.000Z",
    } as Partial<Post> & Pick<Post, "id" | "concept">);
    const live = makePost({ id: "l1", concept: "Live tip", pipeline_stage: "visual" });

    expect(shouldAdvanceInProductionWorker(uat)).toBe(false);
    expect(shouldAdvanceInProductionWorker(archived as Post)).toBe(false);
    expect(shouldAdvanceInProductionWorker(live)).toBe(true);

    const { production, uat: uatPosts } = partitionPostsByAudience([uat, live]);
    expect(uatPosts).toHaveLength(1);
    expect(production).toHaveLength(1);
  });
});
