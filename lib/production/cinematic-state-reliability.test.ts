import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearDeferredAdvance,
  getDeferredAdvanceStats,
  resetDeferredAdvanceStateForTests,
  scheduleDeferredAdvance,
} from "@/lib/agents/run-advancement";
import { planWorkspaceRecovery } from "@/lib/content/recovery";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  getAvailableActions,
  getNextActionLabel,
} from "@/lib/content/workspace";
import {
  buildProductionProgressSnapshot,
  buildVideoExpenditureSummary,
  evaluateVideoJobLease,
  type PostWithProductionState,
  type VideoRenderJobSnapshot,
} from "@/lib/production/progress";
import {
  LeaseLostError,
  runCinematicVideoPipeline,
} from "@/lib/video/cinematic/pipeline";
import {
  CINEMATIC_VIDEO_ENGINE,
  createInitialCinematicMetrics,
  type CinematicClipCheckpoint,
  type CinematicStoryboard,
  type CinematicValidationReport,
} from "@/lib/video/cinematic/types";

function makeVideoPost(
  overrides: Partial<PostWithProductionState> = {}
): PostWithProductionState {
  const nowIso = new Date().toISOString();
  return {
    id: "b0d3caec-db03-4afc-9aed-7dc3b63863b5",
    run_id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
    company_id: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
    platform: "facebook",
    content_type: "video",
    content_category: "overstock",
    concept: "Powered Through the Night",
    caption: "Stay powered through every Jamaican outage.",
    hashtags: ["#TropicalBattery"],
    visual_prompt: null,
    image_url: null,
    video_url: null,
    branded_video_url: null,
    video_operation_id: null,
    media_provider: "cinematic-kie",
    pipeline_stage: "producing",
    gate1_status: "approved",
    gate1_reviewed_at: nowIso,
    gate1_reviewed_by: null,
    gate2_status: "pending",
    gate2_reviewed_at: null,
    gate2_reviewed_by: null,
    edit_feedback: null,
    scheduled_at: null,
    published_at: null,
    zernio_post_id: null,
    error_message: null,
    featured_product_id: null,
    offer_validation_status: null,
    offer_validation_reason: null,
    created_at: nowIso,
    updated_at: nowIso,
    latest_video_job: null,
    ...overrides,
  } as PostWithProductionState;
}

function makeActiveJob(
  overrides: Partial<VideoRenderJobSnapshot> = {}
): VideoRenderJobSnapshot {
  const now = Date.now();
  return {
    id: "ef31ead2-4fe7-429f-b803-344ea318f046",
    state: "rendering",
    engine: "cinematic-kie",
    leaseToken: "lease-token-active-1",
    leaseExpiresAt: new Date(now + 180_000).toISOString(),
    createdAt: new Date(now - 120_000).toISOString(),
    updatedAt: new Date(now - 5_000).toISOString(),
    errorMessage: null,
    attemptCount: 1,
    ...overrides,
  };
}

function makeClipCheckpoint(
  sceneNumber: number,
  overrides: Partial<CinematicClipCheckpoint> = {}
): CinematicClipCheckpoint {
  return {
    sceneNumber,
    status: "succeeded",
    taskId: `task-${sceneNumber}`,
    refImageUrl: `https://example.com/ref-${sceneNumber}.png`,
    refStoragePath: `refs/scene-${sceneNumber}.png`,
    clipStoragePath: `clips/scene-${sceneNumber}.mp4`,
    clipLocalPath: null,
    creditsReserved: 0,
    creditsConsumed: 16,
    balanceBefore: 1016 - (sceneNumber - 1) * 16,
    balanceAfter: 1016 - sceneNumber * 16,
    costTimeSec: 25,
    attempts: 1,
    error: null,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeValidationReport(
  overrides: Partial<CinematicValidationReport> = {}
): CinematicValidationReport {
  return {
    outputPath: "/tmp/final.mp4",
    thumbPath: "/tmp/thumb.jpg",
    fileSizeBytes: 23_504_670,
    durationSec: 29.1,
    movingFootageSec: 20,
    width: 1080,
    height: 1920,
    fps: 30,
    hasVideoStream: true,
    hasAudioStream: true,
    checksPassed: true,
    errors: [],
    validatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeValidStoryboard(): CinematicStoryboard {
  return {
    engine: CINEMATIC_VIDEO_ENGINE,
    title: "Powered Through the Night",
    category: "overstock",
    product: {
      sku: "BATT-DEEP-12V",
      name: "Tropical Deep Cycle Battery",
      verified_specs: ["12V Deep Cycle", "Heavy-duty backup power"],
    },
    creative_concept: "Commercial backup power narrative across Jamaica",
    visual_continuity_bible: {
      vehicle: "Modern Jamaican family home with clean backup power setup",
      protagonist: "Confident Jamaican homeowner and certified technician",
      setting_and_lighting: "Warm tropical twilight to crisp modern indoor glow",
    },
    audio_direction: {
      voice_profile: "Warm authoritative broadcast narrator",
      music_direction: "Uplifting modern commercial bed",
      sfx_cues: [],
    },
    closing_cta: {
      headline: "Stay Powered Through the Night",
      cta_text: "Visit Tropical Battery today",
      tagline: "Powering Jamaica forward",
    },
    total_duration_sec: 29,
    scenes: [
      {
        scene_number: 1,
        type: "ai_video",
        title: "Night Storm Hook",
        duration_sec: 5,
        narrative_purpose: "Establish evening power outage tension",
        visual_description: "Night storm rolls across Kingston hillside while warm lights stay on",
        camera_direction: "Slow cinematic push-in",
        reference_image_prompt: "Kingston hillside home glowing steadily at dusk",
        video_motion_prompt: "Slow push-in as rain falls outside glowing windows",
        authentic_product_placement: "Home backup power lighting remains uninterrupted",
        narration: "When the grid flickers at night across Jamaica,",
        captions: ["When the grid flickers at night"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 2,
        type: "ai_video",
        title: "Family Continuity",
        duration_sec: 5,
        narrative_purpose: "Show family comfort uninterrupted",
        visual_description: "Family working calmly indoors while street dims",
        camera_direction: "Smooth interior tracking pan",
        reference_image_prompt: "Warm lit Jamaican living room during dusk",
        video_motion_prompt: "Smooth interior dolly showing laptop and lights steady",
        authentic_product_placement: "Steady indoor lighting powered by backup system",
        narration: "your family and business still depend on reliable backup power.",
        captions: ["Your family depends on reliable power"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 3,
        type: "ai_video",
        title: "Solution Reveal",
        duration_sec: 5,
        narrative_purpose: "Reveal dependable battery installation",
        visual_description: "Clean battery installation in bright utility space",
        camera_direction: "Orbit reveal",
        reference_image_prompt: "Modern energy storage setup in clean garage",
        video_motion_prompt: "Subtle dramatic lighting sweep across power unit",
        authentic_product_placement: "Clean residential energy storage room",
        narration: "Tropical Battery keeps your essential systems running smoothly.",
        captions: ["Tropical Battery keeps you running"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 4,
        type: "ai_video",
        title: "Local Expertise",
        duration_sec: 5,
        narrative_purpose: "Reinforce local warranty and support",
        visual_description: "Technician inspecting installation with confidence",
        camera_direction: "Close-up rack focus",
        reference_image_prompt: "Smiling technician checking power inverter",
        video_motion_prompt: "Steady cinematic handheld closeup",
        authentic_product_placement: "Certified service inspection",
        narration: "Engineered for deep-cycle endurance and backed by local experts.",
        captions: ["Backed by local experts islandwide"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 5,
        type: "product_hero",
        title: "Product Hero",
        duration_sec: 5,
        narrative_purpose: "Highlight verified SKU",
        visual_description: "Featured battery product hero card",
        camera_direction: "Gentle zoom",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Verified catalog product photograph",
        narration: "Available in stock now across all Tropical Battery branches.",
        captions: ["In stock islandwide today"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 6,
        type: "brand_closing",
        title: "Brand Closing CTA",
        duration_sec: 4,
        narrative_purpose: "Close with clear brand CTA",
        visual_description: "Tropical Battery closing lockup",
        camera_direction: "Static lockup",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Official Tropical Battery logo lockup",
        narration: "Visit Tropical Battery today.",
        captions: ["Visit Tropical Battery today"],
        transition_out: "fade_black",
        transition_duration_sec: 0.35,
      },
    ],
  };
}

describe("Cinematic production state, progress, lease ownership & recovery", () => {
  afterEach(() => {
    resetDeferredAdvanceStateForTests();
    vi.restoreAllMocks();
  });

  // 1. Active production never displays Resume production
  it("never displays Resume production when a video render job has a valid active lease", () => {
    const job = makeActiveJob();
    const post = makeVideoPost({
      pipeline_stage: "producing",
      video_operation_id: null,
      latest_video_job: job,
    });

    const ux = deriveContentUxStatus(post);
    expect(ux.status).toBe("generating");
    expect(ux.label).toBe("In production");
    expect(ux.stalled).toBeFalsy();

    const recovery = planWorkspaceRecovery(post);
    expect(recovery.action).toBe("none");
    expect(recovery.label).toBeNull();

    const actions = getAvailableActions(post, { canAuthorize: true });
    expect(actions).not.toContain("resume_production");
    expect(getNextActionLabel(post, { canAuthorize: true })).toBe(
      "View progress"
    );
  });

  // 2. Queued content is distinguished from actively processing content
  it("distinguishes Queued content from actively processing In production content", () => {
    const now = Date.now();
    const queuedPost = makeVideoPost({
      pipeline_stage: "ideation",
      gate1_reviewed_at: new Date(now - 10_000).toISOString(),
      updated_at: new Date(now - 10_000).toISOString(),
      latest_video_job: {
        id: "job-queued",
        state: "pending",
        engine: "cinematic-kie",
        leaseToken: null,
        leaseExpiresAt: null,
        createdAt: new Date(now - 5_000).toISOString(),
        updatedAt: new Date(now - 5_000).toISOString(),
      },
    });

    const queuedUx = deriveContentUxStatus(queuedPost, now);
    expect(queuedUx.status).toBe("waiting");
    expect(queuedUx.label).toBe("Queued");
    expect(queuedUx.stalled).toBeFalsy();
    expect(getAvailableActions(queuedPost, { canAuthorize: true })).not.toContain(
      "resume_production"
    );

    const activePost = makeVideoPost({
      pipeline_stage: "producing",
      latest_video_job: makeActiveJob(),
    });
    const activeUx = deriveContentUxStatus(activePost, now);
    expect(activeUx.status).toBe("generating");
    expect(activeUx.label).toBe("In production");
  });

  // 3 & 4. Progress advances monotonically through all 9 cinematic stages and survives refreshes
  it("advances monotonically through all 9 cinematic stages and reconstructs completed stages after reload", () => {
    const metrics = createInitialCinematicMetrics({
      campaignCreditLimit: 128,
    });
    metrics.stage = "narration";
    metrics.artifacts.storyboardPersisted = true;
    metrics.clips = [1, 2, 3, 4].map((sceneNumber) =>
      makeClipCheckpoint(sceneNumber)
    );
    metrics.expenditure.actualKieCredits = 64;
    metrics.expenditure.reservedKieCredits = 0;

    const job = makeActiveJob();
    const snapshot = buildProductionProgressSnapshot({
      contentType: "video",
      pipelineStage: "producing",
      uxStatus: "generating",
      caption: "Caption ready",
      gate1Status: "approved",
      job,
      engine: "cinematic-kie",
      metrics: metrics as unknown as Record<string, unknown>,
      campaignLimit: 128,
      campaignCommittedCredits: 64,
    });

    expect(snapshot.health).toBe("active");
    expect(snapshot.stages).toHaveLength(9);
    expect(snapshot.stages.map((s) => s.id)).toEqual([
      "queued",
      "cinematic_storyboard",
      "cinematic_reference_images",
      "cinematic_moving_footage",
      "cinematic_voiceover",
      "cinematic_assembly",
      "cinematic_validation",
      "cinematic_uploading",
      "ready_for_review",
    ]);

    expect(snapshot.stages[0].status).toBe("completed");
    expect(snapshot.stages[1].status).toBe("completed");
    expect(snapshot.stages[2].status).toBe("completed");
    expect(snapshot.stages[3].status).toBe("completed");
    expect(snapshot.stages[3].label).toContain("4/4 clips");
    expect(snapshot.stages[4].status).toBe("processing");
    expect(snapshot.stages[5].status).toBe("pending");
    expect(snapshot.stages[8].status).toBe("pending");
  });

  // 5. Temporary API/DB errors return 503 instead of resetting to job=none
  it("returns HTTP 503 on transient DB failure in GET /production-progress instead of job=none", async () => {
    vi.resetModules();
    vi.doMock("@/lib/api/require-post-access", () => ({
      requirePostMutationAccess: vi.fn().mockResolvedValue({
        ok: true,
        sessionUser: { id: "u1", role: "admin", companyId: "c1" },
        companyId: "c1",
        post: makeVideoPost(),
        admin: {
          schema: () => ({
            from: () => ({
              select: () => ({
                eq: () => ({
                  order: () => ({
                    limit: vi.fn().mockResolvedValue({
                      data: null,
                      error: {
                        message:
                          "TypeError: fetch failed (UND_ERR_CONNECT_TIMEOUT)",
                      },
                    }),
                  }),
                }),
              }),
            }),
          }),
        },
      }),
    }));
    vi.doMock("@/lib/supabase/resilience", async () => {
      const actual = await vi.importActual<
        typeof import("@/lib/supabase/resilience")
      >("@/lib/supabase/resilience");
      return {
        ...actual,
        withSupabaseTransientRetry: async <T>(fn: () => Promise<T>) => fn(),
      };
    });

    const { GET } = await import(
      "@/app/api/posts/[id]/production-progress/route"
    );
    const res = await GET(
      new Request("http://localhost/api/posts/p1/production-progress"),
      {
        params: { id: "b0d3caec-db03-4afc-9aed-7dc3b63863b5" },
      }
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/temporary database connection/i);
  });

  // 6. Failed jobs display their actual failure stage while preserving completed stages
  it("identifies the actual failed stage while preserving earlier completed stages", () => {
    const metrics = createInitialCinematicMetrics({ campaignCreditLimit: 128 });
    (metrics as typeof metrics & { failedStage?: string }).failedStage =
      "assembly";
    metrics.stage = "failed";
    metrics.lastError = "FFmpeg exited with code 1";
    metrics.artifacts.storyboardPersisted = true;
    metrics.artifacts.narrationStoragePath = "audio/narration-master.wav";
    metrics.clips = [1, 2, 3, 4].map((sceneNumber) =>
      makeClipCheckpoint(sceneNumber)
    );
    metrics.expenditure.actualKieCredits = 64;

    const failedJob = makeActiveJob({
      state: "failed",
      leaseToken: null,
      leaseExpiresAt: null,
      errorMessage: "FFmpeg exited with code 1",
    });

    const snapshot = buildProductionProgressSnapshot({
      contentType: "video",
      pipelineStage: "failed",
      uxStatus: "needs_attention",
      gate1Status: "approved",
      errorMessage: "FFmpeg exited with code 1",
      job: failedJob,
      engine: "cinematic-kie",
      metrics: metrics as unknown as Record<string, unknown>,
    });

    expect(snapshot.health).toBe("failed");
    expect(snapshot.activeStageId).toBe("cinematic_assembly");
    expect(snapshot.stages[0].status).toBe("completed");
    expect(snapshot.stages[3].status).toBe("completed");
    expect(snapshot.stages[4].status).toBe("completed");
    expect(snapshot.stages[5].status).toBe("failed");
    expect(snapshot.stages[6].status).toBe("pending");
  });

  // 7. Expired job leases are handled safely (stalled status + stale worker fencing)
  it("detects expired leases as Production stalled and fences stale workers from clobbering newer state", async () => {
    const now = Date.now();
    const expiredJob = makeActiveJob({
      state: "rendering",
      leaseToken: "old-token",
      leaseExpiresAt: new Date(now - 30_000).toISOString(),
      updatedAt: new Date(now - 180_000).toISOString(),
    });

    const lease = evaluateVideoJobLease(expiredJob, now);
    expect(lease.hasValidLease).toBe(false);
    expect(lease.leaseExpired).toBe(true);
    expect(lease.isAbandoned).toBe(true);

    const post = makeVideoPost({
      pipeline_stage: "producing",
      latest_video_job: expiredJob,
    });
    const ux = deriveContentUxStatus(post, now);
    expect(ux.status).toBe("waiting");
    expect(ux.label).toBe("Production stalled");
    expect(ux.stalled).toBe(true);
    expect(getAvailableActions(post, { canAuthorize: true })).toContain(
      "resume_production"
    );

    const finishJob = vi.fn();
    const result = await runCinematicVideoPipeline(
      {
        jobId: "job-1",
        leaseToken: "stale-token",
        postId: post.id,
        companyId: post.company_id,
        companyName: "Tropical Battery Company Limited",
        platform: "facebook",
        runId: post.run_id,
        concept: post.concept ?? "Powered Through the Night",
        caption: post.caption ?? "",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: makeValidStoryboard(),
        existingMetrics: createInitialCinematicMetrics({
          campaignCreditLimit: 128,
        }),
        workDir: fs.mkdtempSync(path.join(os.tmpdir(), "tropiad-lease-test-")),
      },
      {
        artifactStore: {
          uploadFile: vi.fn(),
          downloadFile: vi.fn().mockResolvedValue(false),
        },
        jobRepo: {
          getCampaignCommittedCredits: vi.fn().mockResolvedValue(0),
          saveProgress: vi
            .fn()
            .mockRejectedValue(new LeaseLostError("job-1", "stale-token")),
          finishJob,
        },
      }
    );

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(/lost its active worker lease/i);
    expect(finishJob).not.toHaveBeenCalled();
  });

  // 8. Repeated Resume requests cannot duplicate provider submissions
  it("rejects POST /resume-production with HTTP 409 when a video render job holds a valid active lease", async () => {
    vi.resetModules();
    const activeRow = {
      id: "ef31ead2-4fe7-429f-b803-344ea318f046",
      state: "rendering",
      engine: "cinematic-kie",
      lease_token: "live-lease-123",
      lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
      error_message: null,
      attempt_count: 1,
      created_at: new Date(Date.now() - 60_000).toISOString(),
      updated_at: new Date().toISOString(),
    };
    const kickAdvanceRun = vi.fn();

    vi.doMock("@/lib/api/require-post-access", () => ({
      requirePostMutationAccess: vi.fn().mockResolvedValue({
        ok: true,
        sessionUser: { id: "u1", role: "admin", companyId: "c1" },
        companyId: "c1",
        post: makeVideoPost({ pipeline_stage: "producing" }),
        admin: {
          schema: () => ({
            from: () => ({
              select: () => ({
                eq: () => ({
                  order: () => ({
                    limit: vi.fn().mockResolvedValue({
                      data: [activeRow],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        },
      }),
    }));
    vi.doMock("@/lib/agents/run-advancement", () => ({
      countEligibleProductionPosts: vi.fn().mockResolvedValue(1),
      kickAdvanceRun,
    }));

    const { POST } = await import(
      "@/app/api/posts/[id]/resume-production/route"
    );
    const res = await POST(
      new Request("http://localhost/api/posts/p1/resume-production", {
        method: "POST",
      }),
      { params: { id: "b0d3caec-db03-4afc-9aed-7dc3b63863b5" } }
    );

    expect(res.status).toBe(409);
    expect(kickAdvanceRun).not.toHaveBeenCalled();
  });

  // 9. Deferred advancement timers are deduplicated
  it("deduplicates deferred advancement timers for the same campaign run", () => {
    const runId = "3c371142-7f02-47ec-b1cb-1f9356289ff9";
    resetDeferredAdvanceStateForTests();

    const first = scheduleDeferredAdvance(runId, 5000, "lock_busy");
    const second = scheduleDeferredAdvance(runId, 5000, "lock_busy");
    const third = scheduleDeferredAdvance(runId, 5000, "lock_busy");

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(third).toBe(false);

    const stats = getDeferredAdvanceStats(runId);
    expect(stats.hasPendingTimer).toBe(true);
    expect(stats.lockBusyAttempts).toBe(1);

    clearDeferredAdvance(runId, { resetAttempts: true });
    expect(getDeferredAdvanceStats(runId)).toEqual({
      hasPendingTimer: false,
      lockBusyAttempts: 0,
    });
  });

  // 10. Credit expenditure is accurately displayed (including pending reconciliation)
  it("accurately computes confirmed, reserved, remaining, and uncertain Kie.ai credit expenditure", () => {
    const metrics = createInitialCinematicMetrics({ campaignCreditLimit: 128 });
    metrics.expenditure.estimatedKieCredits = 64;
    metrics.expenditure.actualKieCredits = 0;
    metrics.expenditure.reservedKieCredits = 0;
    metrics.clips = [
      makeClipCheckpoint(1, { status: "succeeded", creditsConsumed: 16, creditsReserved: 0 }),
      makeClipCheckpoint(2, { status: "succeeded", creditsConsumed: 16, creditsReserved: 0 }),
      makeClipCheckpoint(3, { status: "succeeded", creditsConsumed: 16, creditsReserved: 0 }),
      makeClipCheckpoint(4, { status: "uncertain", creditsConsumed: 0, creditsReserved: 16 }),
    ];

    const summary = buildVideoExpenditureSummary(
      metrics as unknown as Record<string, unknown>,
      { campaignCommittedCredits: 64, defaultCampaignLimit: 128 }
    );

    expect(summary).not.toBeNull();
    expect(summary!.confirmedCredits).toBe(48);
    expect(summary!.reservedCredits).toBe(16);
    expect(summary!.uncertainCredits).toBe(16);
    expect(summary!.reconciliationPending).toBe(true);
    expect(summary!.completedClips).toBe(3);
    expect(summary!.totalClips).toBe(4);
    expect(summary!.remainingVideoCredits).toBe(0);
    expect(summary!.campaignLimit).toBe(128);
    expect(summary!.remainingCampaignCredits).toBe(64);
  });

  // 11. Completed footage, storyboard, refs, and narration are reused during recovery (ZERO paid calls)
  it("reuses persisted storyboard, reference images, all 4 clips, and narration WAVs during recovery with 0 paid calls", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "tropiad-recovery-"));
    const storyboard = makeValidStoryboard();
    const existingMetrics = createInitialCinematicMetrics({
      campaignCreditLimit: 128,
    });
    existingMetrics.artifacts.storyboardPersisted = true;
    existingMetrics.clips = [1, 2, 3, 4].map((sceneNumber) =>
      makeClipCheckpoint(sceneNumber)
    );
    existingMetrics.expenditure.actualKieCredits = 64;

    const claudeInvoker = vi.fn();
    const generateReferenceImage = vi.fn();
    const createImageToVideoTask = vi.fn();
    const synthesizeLine = vi.fn();
    const renewLease = vi.fn().mockResolvedValue(true);

    const outMp4 = path.join(workDir, "final.mp4");
    const outThumb = path.join(workDir, "thumb.jpg");
    const outNar = path.join(workDir, "narration-master.wav");
    fs.writeFileSync(outMp4, "fake-mp4");
    fs.writeFileSync(outThumb, "fake-jpg");
    fs.writeFileSync(outNar, "fake-wav");

    const result = await runCinematicVideoPipeline(
      {
        jobId: "ef31ead2-4fe7-429f-b803-344ea318f046",
        leaseToken: "recovery-lease-1",
        postId: "b0d3caec-db03-4afc-9aed-7dc3b63863b5",
        companyId: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
        companyName: "Tropical Battery Company Limited",
        platform: "facebook",
        runId: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
        concept: "Powered Through the Night",
        caption: "Stay powered",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: storyboard,
        existingMetrics,
        workDir,
      },
      {
        claudeInvoker,
        referenceProvider: { generateReferenceImage },
        kieProvider: {
          model: "bytedance/v1-pro-fast-image-to-video",
          expectedCreditsPerClip: 16,
          getCreditBalance: vi.fn().mockResolvedValue(952),
          uploadReferenceImage: vi.fn(),
          createVideoTask: createImageToVideoTask,
          getTaskStatus: vi.fn(),
          downloadVideo: vi.fn(),
        },
        voiceoverProvider: { engine: "kokoro", synthesizeLine },
        musicTrack: null,
        artifactStore: {
          uploadFile: vi.fn().mockImplementation(async ({ storagePath }) => ({
            publicUrl: `https://storage.test/${storagePath}`,
            storagePath,
          })),
          downloadFile: vi.fn().mockImplementation(async (_sp, localPath) => {
            fs.mkdirSync(path.dirname(localPath), { recursive: true });
            fs.writeFileSync(localPath, "cached-bytes");
            return true;
          }),
        },
        jobRepo: {
          getCampaignCommittedCredits: vi.fn().mockResolvedValue(64),
          renewLease,
          saveProgress: vi.fn().mockResolvedValue(undefined),
          finishJob: vi.fn().mockResolvedValue(undefined),
        },
        assembler: vi.fn().mockResolvedValue({
          mp4Path: outMp4,
          thumbPath: outThumb,
          narrationPath: outNar,
          captionCues: [],
          validation: makeValidationReport({
            outputPath: outMp4,
            thumbPath: outThumb,
          }),
        }),
      }
    );

    expect(result.status).toBe("ready");
    expect(claudeInvoker).not.toHaveBeenCalled();
    expect(generateReferenceImage).not.toHaveBeenCalled();
    expect(createImageToVideoTask).not.toHaveBeenCalled();
    expect(synthesizeLine).not.toHaveBeenCalled();
    expect(result.metrics.expenditure.actualKieCredits).toBe(64);
  });

  // 12. Finished video transitions automatically to Ready for review
  it("transitions finished video automatically to Ready for review with all 9 stages completed", () => {
    const readyJob: VideoRenderJobSnapshot = {
      id: "ef31ead2-4fe7-429f-b803-344ea318f046",
      state: "ready",
      engine: "cinematic-kie",
      leaseToken: null,
      leaseExpiresAt: null,
      createdAt: "2026-12-10T15:55:46Z",
      updatedAt: "2026-12-10T16:05:22Z",
      errorMessage: null,
      attemptCount: 1,
    };
    const post = makeVideoPost({
      pipeline_stage: "ready",
      gate2_status: "pending",
      video_url: "https://storage.test/final.mp4",
      image_url: "https://storage.test/thumb.jpg",
      latest_video_job: readyJob,
    });

    const ux = deriveContentUxStatus(post);
    expect(ux.status).toBe("ready_for_review");
    expect(ux.label).toBe("Ready for review");

    const metrics = createInitialCinematicMetrics({ campaignCreditLimit: 128 });
    metrics.stage = "ready";
    metrics.artifacts.storyboardPersisted = true;
    metrics.artifacts.narrationStoragePath = "audio/narration-master.wav";
    metrics.artifacts.outputStoragePath = "final.mp4";
    metrics.validation = makeValidationReport();
    metrics.clips = [1, 2, 3, 4].map((sceneNumber) =>
      makeClipCheckpoint(sceneNumber)
    );
    metrics.expenditure.actualKieCredits = 64;

    const snapshot = buildProductionProgressSnapshot({
      contentType: "video",
      pipelineStage: "ready",
      uxStatus: ux.status,
      videoUrl: post.video_url,
      gate1Status: "approved",
      job: readyJob,
      engine: "cinematic-kie",
      metrics: metrics as unknown as Record<string, unknown>,
      campaignLimit: 128,
      campaignCommittedCredits: 64,
    });

    expect(snapshot.health).toBe("complete");
    expect(snapshot.stages.every((s) => s.status === "completed")).toBe(true);
    expect(snapshot.expenditure?.confirmedCredits).toBe(64);
    expect(snapshot.expenditure?.remainingCampaignCredits).toBe(64);
  });
});
