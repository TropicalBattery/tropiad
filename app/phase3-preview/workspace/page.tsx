import { notFound } from "next/navigation";

import { ContentWorkspace } from "@/components/workspace/ContentWorkspace";
import { resolveWorkspaceCapabilities } from "@/lib/content/capabilities";
import type { Post } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";

/**
 * Local-only UI preview for Phase 3 workspace screenshots.
 * Gated: NODE_ENV=development and PHASE3_UI_PREVIEW=1.
 * Does not touch production data or require auth.
 */
function fixturePosts(): Post[] {
  const now = new Date().toISOString();
  const posts: Array<Partial<Post> & Pick<Post, "id" | "concept" | "content_type" | "pipeline_stage" | "gate1_status" | "gate2_status">> = [
    {
      id: "preview-idea",
      content_type: "Image",
      concept: "Stay powered through Jamaican heat with deep-cycle reliability.",
      caption: null,
      image_url: null,
      gate1_status: "pending",
      gate2_status: "pending",
      pipeline_stage: "ideation",
    },
    {
      id: "preview-ready",
      content_type: "Image",
      concept: "Salt-air corrosion tips for coastal drivers.",
      caption:
        "Protect your battery from salt air. Ask us about marine-ready options.",
      hashtags: ["TropicalBattery", "SaltAir"],
      image_url: "/icon.png",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "ready",
      media_provider: "template-composition",
    },
    {
      id: "preview-approved",
      content_type: "Carousel",
      concept: "Multi-slide carousel: power through the heat.",
      caption: "Built for Jamaican roads — island-wide support.",
      image_url: "/icon.png",
      gate1_status: "approved",
      gate2_status: "approved",
      pipeline_stage: "ready",
      media_provider: "programmatic-carousel",
    },
    {
      id: "preview-attention",
      content_type: "Video",
      concept: "Video concept waiting on provider availability.",
      caption: "Draft caption retained after provider outage.",
      image_url: null,
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "failed",
      error_message:
        'Veo model "veo-2.0" not found (HTTP 404) — provider retired. Raw stack: TypeError: fetch failed at poll()',
    },
    {
      id: "preview-video-v3",
      content_type: "Video",
      concept: "Educational V3 programmatic video (local fixture preview).",
      caption:
        "Heat, short trips, and clean terminals — ask an expert at Tropical Battery.",
      image_url: "/phase3-preview/c-educational-thumb.jpg",
      video_url: "/phase3-preview/c-educational.mp4",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "ready",
      media_provider: "programmatic-video-v3",
      error_message: null,
    },
    {
      id: "preview-published",
      content_type: "Image",
      concept: "Island-wide roadside assistance reminder.",
      caption: "Need a boost? We are closer than you think.",
      image_url: "/icon.png",
      gate1_status: "approved",
      gate2_status: "approved",
      pipeline_stage: "published",
      zernio_post_id: "z-preview-1",
      published_at: now,
    },
    {
      id: "preview-rejected",
      content_type: "Image",
      concept: "Expired seasonal concept from a prior campaign week.",
      caption: "Historical rejected draft retained for audit.",
      image_url: null,
      gate1_status: "rejected",
      gate2_status: "pending",
      pipeline_stage: "rejected",
    },
  ];

  return posts.map((partial) => ({
    company_id: "preview",
    platform: "instagram",
    content_category: "educational",
    hashtags: ["TropicalBattery"],
    video_url: null,
    video_operation_id: null,
    branded_video_url: null,
    scheduled_at: null,
    suggested_time_tag: null,
    suggested_scheduled_at: null,
    published_at: null,
    zernio_post_id: null,
    run_id: null,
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
    created_at: now,
    updated_at: now,
    ...partial,
  })) as Post[];
}

export default function Phase3WorkspacePreviewPage() {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.PHASE3_UI_PREVIEW !== "1"
  ) {
    notFound();
  }

  const capabilities = resolveWorkspaceCapabilities();

  return (
    <main className="min-h-screen bg-bg-page p-4 md:p-8">
      <p className="mb-4 text-xs text-text-muted">
        Phase 3 local UI preview (fixture data — not live records).
      </p>
      <ContentWorkspace
        initialPosts={fixturePosts()}
        initialContentRuns={[]}
        companySlug="tropical-battery"
        canAuthorize
        capabilities={capabilities}
        demoMode
        previewMode
      />
    </main>
  );
}
