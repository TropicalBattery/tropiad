import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it, vi } from "vitest";

import {
  V2_CAPTION_STYLE,
  buildSynchronizedAudioAndCaptionSchedule,
  computeCaptionBoxY,
  validateRenderedCommercial,
} from "@/lib/video/cinematic/assemble";
import {
  assertClaudeBudget,
  classifyVideoRevisionScope,
  sumCampaignCommittedCredits,
  validateKieClipSubmission,
} from "@/lib/video/cinematic/budget";
import {
  runCinematicVideoPipeline,
  type CinematicArtifactStore,
  type CinematicJobRepository,
} from "@/lib/video/cinematic/pipeline";
import {
  applyPronunciationRules,
  type KieTaskRecord,
  type KieVideoProvider,
  type ReferenceImageProvider,
  type VoiceoverProvider,
} from "@/lib/video/cinematic/providers";
import {
  generateCinematicStoryboard,
  inferCinematicCategory,
} from "@/lib/video/cinematic/storyboard";
import {
  CINEMATIC_VIDEO_ENGINE,
  KIE_DEFAULT_MODEL,
  createInitialCinematicMetrics,
  type CinematicJobMetrics,
  type CinematicStoryboard,
} from "@/lib/video/cinematic/types";

function makeSampleStoryboardJson(overrides?: Partial<CinematicStoryboard>): string {
  const base: CinematicStoryboard = {
    engine: CINEMATIC_VIDEO_ENGINE,
    title: "DIN-66 — Start Strong Every Morning",
    category: "overstock",
    product: {
      sku: "HALLUCINATED-SKU", // Should be overridden by exact verified SKU
      name: "DIN-66 49-60-850 CCA-850 12V 17PL",
      verified_specs: ["DIN-66", "850 CCA", "12V", "17-Plate"],
    },
    creative_concept: "A Jamaican commuter starts his morning cleanly with reliable cranking power.",
    visual_continuity_bible: {
      vehicle: "Dark-silver modern sedan",
      protagonist: "Late-30s Jamaican man in navy polo",
      setting_and_lighting: "Kingston golden-hour sunlight with palms",
    },
    audio_direction: {
      voice_profile: "Warm natural narrator",
      music_direction: "Uplifting modern track ducked under narration",
      sfx_cues: [{ time_sec: 18.6, description: "Soft reveal swoosh" }],
    },
    scenes: [
      {
        scene_number: 1,
        type: "ai_video",
        title: "Dawn Driveway",
        duration_sec: 5,
        narrative_purpose: "Hook",
        visual_description: "Sedan in golden driveway",
        camera_direction: "Slow dolly in",
        reference_image_prompt: "Golden hour Jamaican driveway with dark-silver sedan",
        video_motion_prompt: "Smooth dolly push-in",
        authentic_product_placement: "None",
        narration: "Every morning starts with a vehicle that answers.",
        captions: ["Every morning.", "A vehicle that answers."],
        transition_out: "smooth_cut",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 2,
        type: "ai_video",
        title: "Cabin Ready",
        duration_sec: 5,
        narrative_purpose: "Build",
        visual_description: "Driver settles into seat",
        camera_direction: "Medium close-up",
        reference_image_prompt: "Driver seated in modern sedan",
        video_motion_prompt: "Subtle breathing camera",
        authentic_product_placement: "None",
        narration: "Calm, composed, ready to roll.",
        captions: ["No hesitation.", "Ready to roll."],
        transition_out: "smooth_cut",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 3,
        type: "ai_video",
        title: "Clean Ignition",
        duration_sec: 5,
        narrative_purpose: "Peak",
        visual_description: "Hand presses start button",
        camera_direction: "Macro push-in",
        reference_image_prompt: "Close-up hand on engine start button",
        video_motion_prompt: "Gentle macro push-in",
        authentic_product_placement: "None",
        narration: "850 CCA — starts clean every single time.",
        captions: ["850 Cold Cranking Amps.", "Every single time."],
        transition_out: "smooth_cut",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 4,
        type: "ai_video",
        title: "Open Road",
        duration_sec: 5,
        narrative_purpose: "Payoff",
        visual_description: "Sedan cruises palm-lined road",
        camera_direction: "Parallel tracking shot",
        reference_image_prompt: "Sedan driving on palm-lined Jamaican avenue",
        video_motion_prompt: "Smooth parallel tracking shot",
        authentic_product_placement: "None",
        narration: "Confidence under the hood for modern driving.",
        captions: ["Built for modern driving."],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 5,
        type: "product_hero",
        title: "DIN-66 Hero Reveal",
        duration_sec: 5.5,
        narrative_purpose: "Product reveal",
        visual_description: "Confirmed DIN-66 photo on dark studio stage",
        camera_direction: "Gentle zoom",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Confirmed DIN-66 PNG composited via Sharp",
        narration: "The Tropical Battery DIN-66. 12V, 17PL, proven starting power.",
        captions: ["DIN-66 | 850 CCA", "12V · 17-Plate"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 6,
        type: "brand_closing",
        title: "Brand Closing & CTA",
        duration_sec: 4.2,
        narrative_purpose: "CTA",
        visual_description: "Tropical Battery logo and branch CTA",
        camera_direction: "Static zoom + fade",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Official Tropical Battery logo",
        narration: "Available at all branches — start strong.",
        captions: ["Start strong."],
        transition_out: "fade_black",
        transition_duration_sec: 0.35,
      },
    ],
    closing_cta: {
      headline: "Start Every Morning Strong.",
      cta_text: "Available at all branches across Jamaica.",
      tagline: "Tropical Battery — Power You Can Trust.",
    },
    ...overrides,
  };
  return JSON.stringify(base);
}

function makeInMemoryDeps(options?: {
  initialBalance?: number;
  failOnScene?: number;
  preExistingTaskState?: Record<string, KieTaskRecord>;
  campaignCommitted?: number;
}) {
  const files = new Map<string, Buffer>();
  let balance = options?.initialBalance ?? 1016;
  let taskCounter = 0;
  const tasks = new Map<string, KieTaskRecord>(
    Object.entries(options?.preExistingTaskState ?? {})
  );
  const progressHistory: CinematicJobMetrics[] = [];
  let finishedState: "ready" | "failed" | null = null;

  const refCalls: number[] = [];
  const kieCreateCalls: number[] = [];
  const voiceCalls: string[] = [];
  let assembleCalls = 0;

  const artifactStore: CinematicArtifactStore = {
    async uploadFile({ storagePath, localPath }) {
      files.set(storagePath, fs.readFileSync(localPath));
      return {
        publicUrl: `https://mock.storage/${storagePath}`,
        storagePath,
      };
    },
    async downloadFile(storagePath, localPath) {
      const buf = files.get(storagePath);
      if (!buf) return false;
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, buf);
      return true;
    },
  };

  const jobRepo: CinematicJobRepository = {
    async getCampaignCommittedCredits() {
      return options?.campaignCommitted ?? 0;
    },
    async saveProgress({ metrics }) {
      progressHistory.push(structuredClone(metrics));
    },
    async finishJob({ state, metrics }) {
      finishedState = state;
      progressHistory.push(structuredClone(metrics));
    },
  };

  const referenceProvider: ReferenceImageProvider = {
    async generateReferenceImage({ sceneNumber, outputPath }) {
      refCalls.push(sceneNumber);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from("fake-png-bytes"));
      return {
        outputPath,
        width: 720,
        height: 1280,
        estimatedNeurons: 57.6,
        freeTier: true,
      };
    },
  };

  const kieProvider: KieVideoProvider = {
    model: KIE_DEFAULT_MODEL,
    expectedCreditsPerClip: 16,
    async getCreditBalance() {
      return balance;
    },
    async uploadReferenceImage(_filePath, fileName) {
      return `https://mock.kie/uploads/${fileName}`;
    },
    async createVideoTask({ imageUrl }) {
      const match = imageUrl.match(/scene-(\d+)/);
      const sceneNum = match ? Number(match[1]) : ++taskCounter;
      kieCreateCalls.push(sceneNum);
      if (options?.failOnScene === sceneNum) {
        const taskId = `task-fail-${sceneNum}`;
        tasks.set(taskId, {
          taskId,
          state: "fail",
          videoUrl: null,
          costTimeSec: 10,
          creditsConsumedApi: 0,
          failCode: "500",
          failMsg: "Simulated provider failure",
        });
        return { taskId };
      }
      const taskId = `task-ok-${sceneNum}-${++taskCounter}`;
      balance -= 16;
      tasks.set(taskId, {
        taskId,
        state: "success",
        videoUrl: `https://mock.kie/videos/${taskId}.mp4`,
        costTimeSec: 25,
        creditsConsumedApi: 16,
        failCode: null,
        failMsg: null,
      });
      return { taskId };
    },
    async getTaskStatus(taskId) {
      const rec = tasks.get(taskId);
      if (!rec) throw new Error(`Unknown taskId ${taskId}`);
      return rec;
    },
    async downloadVideo(_url, outputPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      const buf = Buffer.alloc(150_000, 1);
      fs.writeFileSync(outputPath, buf);
      return { bytes: buf.length };
    },
  };

  const voiceoverProvider: VoiceoverProvider = {
    engine: "kokoro",
    async synthesizeLine({ text, outputPath, config }) {
      const normalized = applyPronunciationRules(text, config?.pronunciationMap);
      voiceCalls.push(normalized);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      // Minimal valid 44-byte WAV header + 1 second of silence
      const header = Buffer.alloc(44 + 48000);
      header.write("RIFF", 0);
      header.writeUInt32LE(36 + 48000, 4);
      header.write("WAVE", 8);
      header.write("fmt ", 12);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24000, 24);
      header.writeUInt32LE(48000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write("data", 36);
      header.writeUInt32LE(48000, 40);
      fs.writeFileSync(outputPath, header);
      return {
        outputPath,
        durationSec: 3.5,
        normalizedText: normalized,
        voiceId: config?.voice ?? "af_heart",
      };
    },
  };

  const assembler = vi.fn(async ({ workDir }) => {
    assembleCalls += 1;
    const mp4Path = path.join(workDir, "final-commercial.mp4");
    const thumbPath = path.join(workDir, "final-thumb.jpg");
    const narrationPath = path.join(workDir, "narration-master.wav");
    fs.writeFileSync(mp4Path, Buffer.alloc(500_000, 2));
    fs.writeFileSync(thumbPath, Buffer.alloc(12_000, 3));
    fs.writeFileSync(narrationPath, Buffer.alloc(24_000, 4));
    return {
      mp4Path,
      thumbPath,
      narrationPath,
      validation: {
        outputPath: mp4Path,
        thumbPath,
        fileSizeBytes: 500_000,
        durationSec: 28.5,
        movingFootageSec: 20,
        width: 1080,
        height: 1920,
        fps: 30,
        hasVideoStream: true,
        hasAudioStream: true,
        checksPassed: true,
        errors: [],
        validatedAt: new Date().toISOString(),
      },
      captionCues: [],
    };
  });

  const claudeInvoker = vi.fn(async () => ({
    rawText: makeSampleStoryboardJson(),
    inputTokens: 1400,
    outputTokens: 3200,
  }));

  return {
    deps: {
      claudeInvoker,
      referenceProvider,
      kieProvider,
      voiceoverProvider,
      musicTrack: null,
      artifactStore,
      jobRepo,
      assembler,
      pollIntervalMs: 0,
      maxPollAttempts: 3,
    },
    spies: {
      files,
      refCalls,
      kieCreateCalls,
      voiceCalls,
      getAssembleCalls: () => assembleCalls,
      getBalance: () => balance,
      getFinishedState: () => finishedState,
      progressHistory,
      claudeInvoker,
    },
  };
}

describe("Cinematic Video Integration — Storyboard, Claims & Category Coverage", () => {
  it("supports all 8 advertising categories", () => {
    expect(inferCinematicCategory({ concept: "Overstock battery", isOverstock: true })).toBe("overstock");
    expect(inferCinematicCategory({ concept: "Save today special offer", hasPromotion: true })).toBe("promotional");
    expect(inferCinematicCategory({ concept: "Keep your commercial fleet moving" })).toBe("fleet");
    expect(inferCinematicCategory({ concept: "Christmas road trip holiday power" })).toBe("seasonal");
    expect(inferCinematicCategory({ concept: "850 CCA AGM fitment guide" })).toBe("technical");
    expect(inferCinematicCategory({ concept: "EV or hybrid? Why your 12V matters" })).toBe("educational");
    expect(inferCinematicCategory({ concept: "Spotlight battery", hasProduct: true })).toBe("product");
    expect(inferCinematicCategory({ concept: "Morning drive in Kingston" })).toBe("lifestyle");
  });

  it("enforces exact verified SKU and softens absolute guarantees & unsupported all-branch claims", async () => {
    const result = await generateCinematicStoryboard(
      {
        companyName: "Tropical Battery",
        platform: "Instagram",
        concept: "DIN-66 morning dependability spotlight",
        product: {
          sku: "96M918L",
          name: "DIN-66 49-60-850 CCA-850 12V 17PL",
          photoUrl: "https://example.com/din66.png",
          verifiedSpecs: ["DIN-66", "850 CCA", "12V", "17-Plate"],
        },
        promotion: null,
        isOverstock: true,
      },
      async () => ({
        rawText: makeSampleStoryboardJson(),
        inputTokens: 1200,
        outputTokens: 2800,
      })
    );

    // Exact SKU enforced over hallucinated SKU
    expect(result.storyboard.product?.sku).toBe("96M918L");
    // Absolute guarantee removed
    const scene3 = result.storyboard.scenes.find((s) => s.scene_number === 3)!;
    expect(scene3.narration.toLowerCase()).not.toContain("every single time");
    expect(scene3.captions.join(" ").toLowerCase()).not.toContain("every single time");
    // Unsupported all-branch claim removed
    expect(result.storyboard.closing_cta.cta_text.toLowerCase()).not.toContain("all branches");
    expect(result.claudeUsd).toBeLessThan(0.25);
  });

  it("enforces $0.25 Claude per-video budget cap", () => {
    expect(() => assertClaudeBudget(0.20, 0.06, 0.25)).toThrow(/exceeds per-video limit/i);
    expect(() => assertClaudeBudget(0.10, 0.08, 0.25)).not.toThrow();
  });
});

describe("Cinematic Video Integration — Strict Credit Controls & Concurrency Safety", () => {
  it("enforces 64-credit standard cap, 80-credit retry cap, campaign cap, and pricing checks", () => {
    const metrics = createInitialCinematicMetrics({ campaignCreditLimit: 128 });

    // Standard 4th clip (48 -> 64) allowed
    metrics.expenditure.actualKieCredits = 48;
    const ok4 = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 48,
    });
    expect(ok4.allowed).toBe(true);

    // 5th clip (64 -> 80) blocked without explicit retry authorization
    metrics.expenditure.actualKieCredits = 64;
    const blockedNoAuth = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 64,
      isRetry: true,
    });
    expect(blockedNoAuth.allowed).toBe(false);
    if (!blockedNoAuth.allowed) expect(blockedNoAuth.code).toBe("retry_not_authorized");

    // 5th clip allowed ONLY with retryAuthorized = true (up to 80 absolute)
    metrics.budget.retryAuthorized = true;
    const okRetry = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 64,
      isRetry: true,
    });
    expect(okRetry.allowed).toBe(true);

    // 6th clip (80 -> 96) hard blocked even with retryAuthorized = true
    metrics.expenditure.actualKieCredits = 80;
    const blockedOver80 = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 80,
      isRetry: true,
    });
    expect(blockedOver80.allowed).toBe(false);
    if (!blockedOver80.allowed) expect(blockedOver80.code).toBe("job_budget_exceeded");

    // Campaign budget cap blocks submission even if single video has room
    metrics.expenditure.actualKieCredits = 0;
    const blockedCampaign = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 120,
    });
    expect(blockedCampaign.allowed).toBe(false);
    if (!blockedCampaign.allowed) expect(blockedCampaign.code).toBe("campaign_budget_exceeded");

    // Pricing mismatch blocks before submission
    const badPrice = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 32,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 0,
    });
    expect(badPrice.allowed).toBe(false);
    if (!badPrice.allowed) expect(badPrice.code).toBe("pricing_mismatch");

    expect(
      sumCampaignCommittedCredits([
        { engine: "cinematic-kie", expenditure: { actualKieCredits: 64, reservedKieCredits: 0 } as never },
        { engine: "cinematic-kie", expenditure: { actualKieCredits: 32, reservedKieCredits: 16 } as never },
      ])
    ).toBe(112);
  });

  it("blocks duplicate submission while an uncertain/submitted clip is unreconciled", () => {
    const metrics = createInitialCinematicMetrics({});
    metrics.clips[0].status = "uncertain";
    metrics.clips[0].taskId = "task-uncertain-1";
    const res = validateKieClipSubmission({
      model: KIE_DEFAULT_MODEL,
      resolution: "720p",
      durationSec: 5,
      expectedCreditsPerClip: 16,
      liveBalanceCredits: 1016,
      metrics,
      campaignCreditsCommitted: 0,
    });
    expect(res.allowed).toBe(false);
    if (!res.allowed) expect(res.code).toBe("uncertain_submission_pending");
  });
});

describe("Cinematic Video Integration — End-to-End Pipeline, Recovery & Revisions", () => {
  it("runs complete Gate 1 -> Gate 2 cinematic pipeline within 64-credit budget", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-full-"));
    const { deps, spies } = makeInMemoryDeps({ initialBalance: 1016 });

    const res = await runCinematicVideoPipeline(
      {
        jobId: "job-1",
        leaseToken: "lease-1",
        postId: "post-1",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial concept",
        product: {
          sku: "96M918L",
          name: "DIN-66 49-60-850 CCA-850 12V 17PL",
          photoUrl: "https://example.com/din66.png",
          verifiedSpecs: ["DIN-66", "850 CCA", "12V", "17-Plate"],
        },
        productImageBuffer: Buffer.from("fake-product-png"),
        promotion: null,
        workDir: tmp,
      },
      deps
    );

    expect(res.status).toBe("ready");
    expect(spies.refCalls).toEqual([1, 2, 3, 4]);
    expect(spies.kieCreateCalls).toEqual([1, 2, 3, 4]);
    expect(res.metrics.expenditure.actualKieCredits).toBe(64);
    expect(spies.getBalance()).toBe(952);
    expect(res.videoUrl).toContain("cinematic-");
    expect(res.thumbUrl).toContain("-thumb.jpg");
    // Pronunciation rules applied to Kokoro narration
    expect(spies.voiceCalls.some((v) => v.includes("D-I-N sixty-six"))).toBe(true);
  });

  it("resumes after provider failure without regenerating succeeded clips or falling back to V3", async () => {
    const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-fail-"));
    const first = makeInMemoryDeps({ initialBalance: 1016, failOnScene: 3 });

    const failedRes = await runCinematicVideoPipeline(
      {
        jobId: "job-resume",
        leaseToken: "lease-a",
        postId: "post-resume",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial concept",
        product: null,
        productImageBuffer: null,
        promotion: null,
        workDir: tmp1,
      },
      first.deps
    );

    // Fails cleanly (NO silent V3 fallback!) and clips 1-2 are preserved
    expect(failedRes.status).toBe("failed");
    expect(failedRes.videoUrl).toBeNull();
    expect(failedRes.metrics.expenditure.actualKieCredits).toBe(32);
    expect(failedRes.metrics.clips[0].status).toBe("succeeded");
    expect(failedRes.metrics.clips[1].status).toBe("succeeded");
    expect(failedRes.metrics.clips[2].status).toBe("failed");

    // Resume on a new worker with fresh temp dir: clips 1-2 downloaded from storage, only 3-4 generated!
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-resume-"));
    const second = makeInMemoryDeps({ initialBalance: 984 });
    // Copy persisted storage artifacts from run 1 into run 2's store
    for (const [k, v] of Array.from(first.spies.files.entries())) {
      second.spies.files.set(k, v);
    }

    const resumed = await runCinematicVideoPipeline(
      {
        jobId: "job-resume",
        leaseToken: "lease-b",
        postId: "post-resume",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial concept",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: failedRes.storyboard,
        existingMetrics: failedRes.metrics,
        workDir: tmp2,
      },
      second.deps
    );

    expect(resumed.status).toBe("ready");
    expect(second.spies.claudeInvoker).not.toHaveBeenCalled();
    expect(second.spies.kieCreateCalls).toEqual([3, 4]); // Clips 1-2 NOT regenerated!
    expect(resumed.metrics.expenditure.actualKieCredits).toBe(64);
  });

  it("reconciles uncertain Kie.ai submissions on restart without double-charging", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-reconcile-"));
    const existingMetrics = createInitialCinematicMetrics({});
    existingMetrics.clips[0].status = "uncertain";
    existingMetrics.clips[0].taskId = "task-already-done-1";
    existingMetrics.clips[0].creditsReserved = 16;

    const { deps, spies } = makeInMemoryDeps({
      initialBalance: 1000,
      preExistingTaskState: {
        "task-already-done-1": {
          taskId: "task-already-done-1",
          state: "success",
          videoUrl: "https://mock.kie/videos/already-done-1.mp4",
          costTimeSec: 22,
          creditsConsumedApi: 16,
          failCode: null,
          failMsg: null,
        },
      },
    });

    const sb = JSON.parse(makeSampleStoryboardJson()) as CinematicStoryboard;
    const res = await runCinematicVideoPipeline(
      {
        jobId: "job-rec",
        leaseToken: "lease-rec",
        postId: "post-rec",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial concept",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: sb,
        existingMetrics,
        workDir: tmp,
      },
      deps
    );

    expect(res.status).toBe("ready");
    // Scene 1 reconciled instead of resubmitted; only Scenes 2, 3, 4 submitted!
    expect(spies.kieCreateCalls).toEqual([2, 3, 4]);
    expect(res.metrics.expenditure.actualKieCredits).toBe(64);
  });

  it("handles caption, voiceover, music, and product/CTA revisions with ZERO Kie.ai credits", async () => {
    expect(
      classifyVideoRevisionScope("Make captions larger and move lower", {
        hasExistingClips: true,
      })
    ).toMatchObject({ mode: "captions_only", requiresNewKieCredits: false });

    expect(
      classifyVideoRevisionScope("Improve voiceover pronunciation for DIN-66", {
        hasExistingClips: true,
      })
    ).toMatchObject({ mode: "voiceover_only", requiresNewKieCredits: false });

    expect(
      classifyVideoRevisionScope("Lower background music volume slightly", {
        hasExistingClips: true,
      })
    ).toMatchObject({ mode: "music_only", requiresNewKieCredits: false });

    expect(
      classifyVideoRevisionScope("Update closing CTA headline and logo spacing", {
        hasExistingClips: true,
      })
    ).toMatchObject({ mode: "product_cta_only", requiresNewKieCredits: false });

    // Footage retry without authorization refuses to spend credits
    expect(
      classifyVideoRevisionScope("Regenerate scene 2 footage", {
        hasExistingClips: true,
        retryAuthorized: false,
      })
    ).toMatchObject({ requiresNewKieCredits: false });

    // Execute an actual captions_only revision end-to-end and verify 0 Kie.ai & 0 Claude calls
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-rev-"));
    const first = makeInMemoryDeps({ initialBalance: 1016 });
    const initial = await runCinematicVideoPipeline(
      {
        jobId: "job-rev",
        leaseToken: "lease-1",
        postId: "post-rev",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial",
        product: null,
        productImageBuffer: null,
        promotion: null,
        workDir: tmp,
      },
      first.deps
    );
    expect(initial.status).toBe("ready");

    const revRun = makeInMemoryDeps({ initialBalance: 952 });
    for (const [k, v] of Array.from(first.spies.files.entries())) {
      revRun.spies.files.set(k, v);
    }

    const revised = await runCinematicVideoPipeline(
      {
        jobId: "job-rev",
        leaseToken: "lease-2",
        postId: "post-rev",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "Instagram",
        concept: "DIN-66 commercial",
        editFeedback: "Move captions slightly lower and bump font size",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: initial.storyboard,
        existingMetrics: initial.metrics,
        workDir: fs.mkdtempSync(path.join(os.tmpdir(), "cinematic-test-rev2-")),
      },
      revRun.deps
    );

    expect(revised.status).toBe("ready");
    expect(revRun.spies.kieCreateCalls).toEqual([]); // ZERO new Kie.ai clips!
    expect(revRun.spies.refCalls).toEqual([]); // ZERO new Cloudflare refs!
    expect(revRun.spies.claudeInvoker).not.toHaveBeenCalled(); // ZERO Claude spend!
    expect(revRun.spies.getBalance()).toBe(952); // Balance completely unchanged!
    expect(revRun.spies.getAssembleCalls()).toBe(1);
  });
});

describe("Cinematic Video Integration — Audio Sync, Caption Safe Zones & Validation", () => {
  it("applies v2 pronunciation rules and non-overlapping scene-aware caption safe zones", () => {
    expect(applyPronunciationRules("The DIN-66 12V 17PL delivers 850 CCA.")).toBe(
      "The D-I-N sixty-six twelve-volt seventeen-plate delivers 850 C-C-A."
    );
    expect(computeCaptionBoxY(1)).toBe(V2_CAPTION_STYLE.liveActionBoxY);
    expect(computeCaptionBoxY(5)).toBe(V2_CAPTION_STYLE.productHeroBoxY);
    expect(1920 - (V2_CAPTION_STYLE.liveActionBoxY + V2_CAPTION_STYLE.boxHeightPx)).toBeGreaterThanOrEqual(
      V2_CAPTION_STYLE.minBottomSafeMarginPx
    );

    const sb = JSON.parse(makeSampleStoryboardJson()) as CinematicStoryboard;
    const wavMap = new Map(
      sb.scenes.map((s) => [s.scene_number, { wavPath: `line-${s.scene_number}.wav`, durationSec: 3.8 }])
    );
    const { speechTracks, captionCues } = buildSynchronizedAudioAndCaptionSchedule({
      storyboard: sb,
      sceneStartsSec: [0, 4.65, 9.3, 13.95, 18.6, 24.5],
      totalVideoDurSec: 29.0,
      sceneWavPaths: wavMap,
    });

    // Zero speech overlap
    for (let i = 1; i < speechTracks.length; i++) {
      expect(speechTracks[i].startSec).toBeGreaterThan(speechTracks[i - 1].endSec);
    }
    // Scene 6 brand closing omits captions so CTA pill stays unobstructed
    expect(captionCues.every((c) => c.sceneNumber <= 5)).toBe(true);
    expect(captionCues.every((c) => c.fontSizePx === 47)).toBe(true);
  });

  it("validates final MP4 specs and rejects invalid duration, resolution, or missing audio", () => {
    const tmpFile = path.join(os.tmpdir(), `cinematic-val-${Date.now()}.mp4`);
    fs.writeFileSync(tmpFile, Buffer.alloc(200_000, 1));

    const valid = validateRenderedCommercial({
      mp4Path: tmpFile,
      thumbPath: null,
      movingFootageSec: 20,
      probeText:
        "Duration: 00:00:29.85, start: 0.0\nStream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps\nStream #0:1: Audio: aac, 48000 Hz, stereo",
    });
    expect(valid.checksPassed).toBe(true);
    expect(valid.errors).toEqual([]);

    const invalid = validateRenderedCommercial({
      mp4Path: tmpFile,
      thumbPath: null,
      movingFootageSec: 10,
      probeText:
        "Duration: 00:00:12.00, start: 0.0\nStream #0:0: Video: h264, yuv420p, 720x1280, 24 fps",
    });
    expect(invalid.checksPassed).toBe(false);
    expect(invalid.errors.length).toBeGreaterThanOrEqual(4);
    fs.unlinkSync(tmpFile);
  });
});
