import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateAdminClient,
  mockProduceVisual,
  mockValidatePostAtCheckpoint,
  mockStartStep,
  mockCompleteStep,
  mockFailStep,
} = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
  mockProduceVisual: vi.fn(),
  mockValidatePostAtCheckpoint: vi.fn(),
  mockStartStep: vi.fn(),
  mockCompleteStep: vi.fn(),
  mockFailStep: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => mockCreateAdminClient(),
}));

vi.mock("@/lib/agents/visual", async () => {
  const actual = await vi.importActual<typeof import("@/lib/agents/visual")>(
    "@/lib/agents/visual"
  );
  return {
    ...actual,
    produceVisual: (...args: unknown[]) => mockProduceVisual(...args),
  };
});

vi.mock("@/lib/overstock/validation", () => ({
  validatePostAtCheckpoint: (...args: unknown[]) =>
    mockValidatePostAtCheckpoint(...args),
}));

vi.mock("@/lib/agents/run-steps", () => ({
  startStep: (...args: unknown[]) => mockStartStep(...args),
  completeStep: (...args: unknown[]) => mockCompleteStep(...args),
  failStep: (...args: unknown[]) => mockFailStep(...args),
  getStepStatus: vi.fn().mockResolvedValue(null),
  getStepsForRun: vi.fn().mockResolvedValue([]),
  reconcileOrphanedRunStep: vi.fn(),
}));

vi.mock("@/lib/video/cinematic/enqueue", () => ({
  enqueueOrResumeCinematicVideoJob: vi.fn(),
  triggerVideoWorkerBestEffort: vi.fn(),
}));

import { advanceRun } from "@/lib/agents/run-processor";
import { pollVideoCompletion } from "@/lib/agents/visual";
import { deriveContentUxStatus } from "@/lib/content/status";
import { buildProductionProgressSnapshot } from "@/lib/production/progress";
import type { Post } from "@/lib/supabase/types";

describe("Production cinematic worker orchestration (all UAT flags disabled)", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of [
      "CINEMATIC_VIDEO_EXECUTION_MODE",
      "CREATIVE_VIDEO_ENABLED",
      "PHASE3_CONTROLLED_UAT",
      "VERCEL_ENV",
      "DEMO_MODE",
    ]) {
      savedEnv[key] = process.env[key];
    }
    process.env.CINEMATIC_VIDEO_EXECUTION_MODE = "worker";
    process.env.CREATIVE_VIDEO_ENABLED = "true";
    process.env.PHASE3_CONTROLLED_UAT = "false";
    process.env.VERCEL_ENV = "production";
    delete process.env.DEMO_MODE;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("accepts a queued cinematic-kie video job in ads.video_render_jobs without legacy Veo video_operation_id", async () => {
    mockValidatePostAtCheckpoint.mockResolvedValue({
      blocked: false,
      status: "ok",
      summary: "ok",
    });
    mockProduceVisual.mockResolvedValue(undefined);
    mockStartStep.mockResolvedValue("visual-step-1");
    mockCompleteStep.mockResolvedValue(undefined);

    const postUpdates: Array<Record<string, unknown>> = [];
    const runRecord = {
      id: "2ccd6732-c931-4582-bdd0-49663a7c0b07",
      company_id: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
      week_start: "2026-12-07",
      status: "gate1_pending",
      locked_at: null,
      locked_by: null,
      trend_brief: "{}",
    };
    const visualPost = {
      id: "7d05bb7e-60c6-4c1e-9bc4-7f805232154a",
      company_id: runRecord.company_id,
      run_id: runRecord.id,
      platform: "Facebook",
      content_type: "Video",
      concept: "Grand Market Eve celebration",
      caption: "Power the Grand Market vibes.",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "visual",
      video_operation_id: null,
      media_provider: null,
    };

    let postSelectCount = 0;

    const makePostsChain = () => {
      const chain: Record<string, unknown> = {
        select: vi.fn((cols?: string) => {
          chain._selectCols = cols;
          return chain;
        }),
        update: vi.fn((payload: Record<string, unknown>) => {
          postUpdates.push(payload);
          return chain;
        }),
        eq: vi.fn().mockImplementation((col: string, val: unknown) => {
          chain[`_eq_${col}`] = val;
          return chain;
        }),
        in: vi.fn().mockResolvedValue({ count: 1, error: null }),
        is: vi.fn().mockReturnThis(),
        not: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockImplementation(() => {
          // sweepReadyApprovedPosts or eligible-next check
          if (chain._eq_gate2_status === "approved" || chain._selectCols === "id") {
            return Promise.resolve({ data: [], error: null });
          }
          return chain;
        }),
        maybeSingle: vi.fn().mockImplementation(() => {
          postSelectCount += 1;
          // 1st query: ideation approved post -> none
          if (chain._eq_pipeline_stage === "ideation") {
            return Promise.resolve({ data: null, error: null });
          }
          // 2nd query: visual approved post -> our cinematic video post
          if (chain._eq_pipeline_stage === "visual") {
            return Promise.resolve({ data: visualPost, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        }),
        single: vi.fn().mockImplementation(() => {
          // Post-kickoff verification query inside runVisualProduction:
          // video_operation_id is NULL (no Veo!), media_provider is cinematic-kie, stage is producing!
          return Promise.resolve({
            data: {
              video_operation_id: null,
              pipeline_stage: "producing",
              media_provider: "cinematic-kie",
            },
            error: null,
          });
        }),
      };
      return chain;
    };

    const makeRunsChain = () => {
      const chain: Record<string, unknown> = {
        select: vi.fn().mockReturnThis(),
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        neq: vi.fn().mockReturnThis(),
        or: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: runRecord, error: null }),
        single: vi.fn().mockResolvedValue({ data: runRecord, error: null }),
      };
      return chain;
    };

    const makeBrandChain = () => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({
        data: {
          company_id: runRecord.company_id,
          brand_name: "Tropical Battery",
          industry: "automotive",
        },
        error: null,
      }),
    });

    const makeVideoRenderJobsChain = () => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: {
          id: "0c592dc5-2366-40fa-9315-eabb3fad8ce6",
          state: "pending",
        },
        error: null,
      }),
    });

    mockCreateAdminClient.mockReturnValue({
      from: vi.fn((table: string) => {
        if (table === "content_runs") return makeRunsChain();
        if (table === "brand_configs") return makeBrandChain();
        if (table === "posts") return makePostsChain();
        return makeRunsChain();
      }),
      schema: vi.fn(() => ({
        from: vi.fn((table: string) => {
          if (table === "video_render_jobs") return makeVideoRenderJobsChain();
          return makeRunsChain();
        }),
      })),
    });

    const result = await advanceRun(runRecord.id);

    expect(result.advanced).toBe(true);
    expect(mockProduceVisual).toHaveBeenCalledTimes(1);
    expect(mockCompleteStep).toHaveBeenCalledWith("visual-step-1", {
      postId: visualPost.id,
    });
    expect(mockFailStep).not.toHaveBeenCalled();
    expect(postUpdates.some((u) => u.pipeline_stage === "failed")).toBe(false);
    expect(postSelectCount).toBeGreaterThanOrEqual(2);
  });

  it("pollVideoCompletion never marks an active cinematic-kie worker post failed when video_operation_id is null", async () => {
    const postUpdates: Array<Record<string, unknown>> = [];
    const oldTimestamp = new Date(Date.now() - 30 * 60 * 1000).toISOString();

    mockCreateAdminClient.mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        update: vi.fn((payload: Record<string, unknown>) => {
          postUpdates.push(payload);
          return { eq: vi.fn().mockResolvedValue({ error: null }) };
        }),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: "7d05bb7e-60c6-4c1e-9bc4-7f805232154a",
            company_id: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
            pipeline_stage: "producing",
            video_operation_id: null,
            video_url: null,
            caption: "Grand Market vibes",
            concept: "Grand Market video",
            platform: "Facebook",
            updated_at: oldTimestamp,
            created_at: oldTimestamp,
            media_provider: "cinematic-kie",
          },
          error: null,
        }),
      })),
      schema: vi.fn(() => ({
        from: vi.fn(() => ({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({
            data: { id: "0c592dc5-2366-40fa-9315-eabb3fad8ce6" },
            error: null,
          }),
        })),
      })),
    });

    await pollVideoCompletion("7d05bb7e-60c6-4c1e-9bc4-7f805232154a");

    expect(postUpdates).toHaveLength(0);
  });

  it("treats an active leased ads.video_render_jobs record as authoritative in production progress even if posts.pipeline_stage was stale failed", () => {
    const nowMs = Date.now();
    const snapshot = buildProductionProgressSnapshot({
      contentType: "Video",
      pipelineStage: "failed",
      uxStatus: "generating",
      gate1ReviewedAt: new Date(nowMs - 120_000).toISOString(),
      updatedAt: new Date(nowMs - 60_000).toISOString(),
      caption: "Power the Grand Market vibes",
      imageUrl: null,
      videoUrl: null,
      errorMessage: null,
      nowMs,
      job: {
        id: "0c592dc5-2366-40fa-9315-eabb3fad8ce6",
        state: "composing_scenes",
        engine: "cinematic-kie",
        leaseToken: "lease-token-1",
        attemptCount: 1,
        createdAt: new Date(nowMs - 120_000).toISOString(),
        updatedAt: new Date(nowMs - 5_000).toISOString(),
        leaseExpiresAt: new Date(nowMs + 240_000).toISOString(),
        errorMessage: null,
      },
      metrics: {
        engine: "cinematic-kie",
        stage: "reference_images",
        artifacts: { storyboardPersisted: true },
        clips: [
          { sceneNumber: 1, status: "pending" },
          { sceneNumber: 2, status: "pending" },
          { sceneNumber: 3, status: "pending" },
          { sceneNumber: 4, status: "pending" },
        ],
      },
    });

    expect(snapshot.health).toBe("active");
    expect(snapshot.stages.some((s) => s.status === "failed")).toBe(false);
    const refStage = snapshot.stages.find(
      (s) => s.id === "cinematic_reference_images"
    );
    expect(refStage?.status).toBe("processing");
  });

  it("classifies producing cinematic-kie posts with null video_operation_id as generating in UX status", () => {
    const oldTimestamp = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const post = {
      id: "7d05bb7e-60c6-4c1e-9bc4-7f805232154a",
      content_type: "Video",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "producing",
      media_provider: "cinematic-kie",
      video_operation_id: null,
      caption: "Power the Grand Market vibes",
      created_at: oldTimestamp,
      updated_at: oldTimestamp,
      scheduled_at: null,
      published_at: null,
      archived_at: null,
      error_message: null,
    } as unknown as Post;

    const status = deriveContentUxStatus(post);
    expect(status.status).toBe("generating");
  });
});
