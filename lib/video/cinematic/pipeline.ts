import fs from "fs";
import os from "os";
import path from "path";

import {
  classifyVideoRevisionScope,
  resolveCampaignCreditLimit,
  sumCampaignCommittedCredits,
  validateKieClipSubmission,
} from "@/lib/video/cinematic/budget";
import {
  assembleCinematicCommercial,
  type CaptionCue,
} from "@/lib/video/cinematic/assemble";
import {
  CloudflareFreeReferenceProvider,
  KieSeedanceProFastProvider,
  KokoroLocalVoiceProvider,
  resolveLicensedMusicTrack,
  type KieVideoProvider,
  type LicensedMusicTrack,
  type ReferenceImageProvider,
  type VoiceoverProvider,
} from "@/lib/video/cinematic/providers";
import {
  generateCinematicStoryboard,
  type CinematicProductContext,
  type CinematicPromotionContext,
  type ClaudeStoryboardInvoker,
} from "@/lib/video/cinematic/storyboard";
import {
  CINEMATIC_VIDEO_ENGINE,
  KIE_CLIP_DURATION_SEC,
  KIE_CLIP_RESOLUTION,
  KIE_PUBLISHED_CREDITS_PER_CLIP,
  createInitialCinematicMetrics,
  type CinematicClipCheckpoint,
  type CinematicJobMetrics,
  type CinematicStoryboard,
  type CinematicValidationReport,
  type VoiceoverConfig,
} from "@/lib/video/cinematic/types";

export interface CinematicArtifactStore {
  uploadFile(params: {
    storagePath: string;
    localPath: string;
    contentType: string;
  }): Promise<{ publicUrl: string; storagePath: string }>;
  downloadFile(storagePath: string, localPath: string): Promise<boolean>;
}

export class LeaseLostError extends Error {
  readonly jobId: string;
  readonly leaseToken: string;

  constructor(jobId: string, leaseToken: string, detail?: string) {
    super(
      detail ??
        `Video render job ${jobId} lost its active worker lease (${leaseToken.slice(0, 8)}). Aborting stale worker without overwriting newer job state.`
    );
    this.name = "LeaseLostError";
    this.jobId = jobId;
    this.leaseToken = leaseToken;
  }
}

export class JobAlreadyLeasedError extends Error {
  readonly jobId: string;

  constructor(jobId: string, detail?: string) {
    super(
      detail ??
        `Cinematic video job ${jobId} is already leased by another worker; preventing duplicate execution.`
    );
    this.name = "JobAlreadyLeasedError";
    this.jobId = jobId;
  }
}

/**
 * Remove orphaned `tropiad-cinematic-*` temp directories older than `maxAgeMs`
 * from os.tmpdir() so warm serverless instances never exhaust ephemeral /tmp storage.
 */
export function cleanupStaleCinematicTempDirs(
  maxAgeMs = 45 * 60 * 1000,
  baseDir = os.tmpdir()
): number {
  let removed = 0;
  try {
    const now = Date.now();
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("tropiad-cinematic-")) {
        continue;
      }
      const fullPath = path.join(baseDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs >= maxAgeMs) {
          fs.rmSync(fullPath, { recursive: true, force: true });
          removed += 1;
        }
      } catch {
        // Ignore racing or inaccessible temp directories
      }
    }
  } catch {
    // Non-fatal
  }
  return removed;
}

export interface CinematicJobRepository {
  getCampaignCommittedCredits(runId: string | null): Promise<number>;
  renewLease?(params: {
    jobId: string;
    leaseToken: string;
    leaseSeconds?: number;
  }): Promise<boolean>;
  saveProgress(params: {
    jobId: string;
    leaseToken: string;
    metrics: CinematicJobMetrics;
    storyboard?: CinematicStoryboard | null;
    errorMessage?: string | null;
  }): Promise<void>;
  finishJob(params: {
    jobId: string;
    leaseToken: string;
    state: "ready" | "failed";
    metrics: CinematicJobMetrics;
    outputStoragePath?: string | null;
    thumbStoragePath?: string | null;
    errorMessage?: string | null;
  }): Promise<void>;
}

export type CinematicAssemblerFn = typeof assembleCinematicCommercial;

export type CinematicPipelineDeps = {
  claudeInvoker?: ClaudeStoryboardInvoker;
  referenceProvider?: ReferenceImageProvider;
  kieProvider?: KieVideoProvider;
  voiceoverProvider?: VoiceoverProvider;
  musicTrack?: LicensedMusicTrack | null;
  artifactStore: CinematicArtifactStore;
  jobRepo: CinematicJobRepository;
  assembler?: CinematicAssemblerFn;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
};

export type RunCinematicPipelineInput = {
  jobId: string;
  leaseToken: string;
  postId: string;
  companyId: string;
  companyName: string;
  runId: string | null;
  platform: string;
  concept: string;
  caption?: string | null;
  contentCategory?: string | null;
  headline?: string | null;
  supportingText?: string | null;
  callToAction?: string | null;
  campaignAngle?: string | null;
  targetAudience?: string | null;
  editFeedback?: string | null;
  isOverstock?: boolean;
  product: CinematicProductContext | null;
  productImageBuffer: Buffer | null;
  promotion: CinematicPromotionContext | null;
  logoPath?: string;
  voiceConfig?: Partial<VoiceoverConfig>;
  /** Existing storyboard + metrics when resuming an incomplete job or running a targeted revision. */
  existingStoryboard?: CinematicStoryboard | null;
  existingMetrics?: CinematicJobMetrics | null;
  retryAuthorized?: boolean;
  retryAuthorizedBy?: string | null;
  workDir?: string;
};

export type RunCinematicPipelineResult = {
  status: "ready" | "failed";
  storyboard: CinematicStoryboard | null;
  metrics: CinematicJobMetrics;
  videoUrl: string | null;
  thumbUrl: string | null;
  validation: CinematicValidationReport | null;
  captionCues: CaptionCue[];
  errorMessage: string | null;
  leaseLost?: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultStoragePrefix(
  companyId: string,
  postId: string,
  jobId: string
): string {
  return `${companyId}/${postId}/cinematic/${jobId}`;
}

/**
 * Deterministic, zero-cost caption update applied on caption-only revisions
 * so on-screen subtitles reflect the reviewer's request without calling Claude
 * or spending Kie.ai credits.
 */
export function applyCaptionOnlyFeedback(
  storyboard: CinematicStoryboard,
  feedback: string
): CinematicStoryboard {
  const trimmed = feedback.trim();
  if (!trimmed) return storyboard;

  // Match explicit scene replacement: e.g. `Scene 1: "New caption text"` or `change scene 2 caption to "..."`
  const sceneMatch = trimmed.match(
    /scene\s*([1-5])[^"'\n]*["']([^"']{3,90})["']/i
  );
  const quotedMatch = trimmed.match(/["']([^"']{3,90})["']/);
  const uppercaseRequested = /\b(all caps|uppercase)\b/i.test(trimmed);

  const targetSceneNum = sceneMatch ? Number(sceneMatch[1]) : 1;
  const replacementText = sceneMatch
    ? sceneMatch[2].trim()
    : quotedMatch
      ? quotedMatch[1].trim()
      : null;

  return {
    ...storyboard,
    scenes: storyboard.scenes.map((scene) => {
      if (scene.scene_number === 6) return scene;
      let nextCaptions = [...scene.captions];

      if (replacementText && scene.scene_number === targetSceneNum) {
        if (nextCaptions.length > 0) {
          nextCaptions[0] = replacementText;
        } else {
          nextCaptions = [replacementText];
        }
      }
      if (uppercaseRequested) {
        nextCaptions = nextCaptions.map((c) => c.toUpperCase());
      }

      return { ...scene, captions: nextCaptions };
    }),
  };
}

/**
 * Reconcile any clip left in "submitted" or "uncertain" state after a timeout
 * or worker restart before authorizing any new submission or retry.
 */
async function reconcileUncertainClips(params: {
  metrics: CinematicJobMetrics;
  kieProvider: KieVideoProvider;
  artifactStore: CinematicArtifactStore;
  storagePrefix: string;
  workDir: string;
  persist: () => Promise<void>;
}): Promise<void> {
  for (const clip of params.metrics.clips) {
    if (clip.status !== "submitted" && clip.status !== "uncertain") continue;
    if (!clip.taskId) {
      clip.status = "failed";
      clip.error = "Uncertain submission had no recorded taskId; manual review required.";
      clip.creditsReserved = 0;
      clip.updatedAt = new Date().toISOString();
      await params.persist();
      continue;
    }

    const record = await params.kieProvider.getTaskStatus(clip.taskId);
    if (record.state === "success" && record.videoUrl) {
      const localPath = path.join(params.workDir, `scene-${clip.sceneNumber}.mp4`);
      await params.kieProvider.downloadVideo(record.videoUrl, localPath);
      const storagePath = `${params.storagePrefix}/clips/scene-${clip.sceneNumber}.mp4`;
      await params.artifactStore.uploadFile({
        storagePath,
        localPath,
        contentType: "video/mp4",
      });

      const charged =
        typeof record.creditsConsumedApi === "number"
          ? record.creditsConsumedApi
          : KIE_PUBLISHED_CREDITS_PER_CLIP;
      clip.status = "succeeded";
      clip.clipLocalPath = localPath;
      clip.clipStoragePath = storagePath;
      clip.creditsConsumed = charged;
      clip.creditsReserved = 0;
      clip.costTimeSec = record.costTimeSec;
      clip.error = null;
      clip.updatedAt = new Date().toISOString();

      params.metrics.expenditure.actualKieCredits = Number(
        params.metrics.clips
          .reduce((sum, c) => sum + c.creditsConsumed, 0)
          .toFixed(2)
      );
      params.metrics.expenditure.reservedKieCredits = Number(
        params.metrics.clips
          .reduce((sum, c) => sum + c.creditsReserved, 0)
          .toFixed(2)
      );
      await params.persist();
    } else if (record.state === "fail") {
      clip.status = "failed";
      clip.creditsReserved = 0;
      clip.error = `Reconciled failed provider task ${clip.taskId}: ${record.failMsg ?? record.failCode ?? "unknown"}`;
      clip.updatedAt = new Date().toISOString();
      params.metrics.expenditure.reservedKieCredits = Number(
        params.metrics.clips
          .reduce((sum, c) => sum + c.creditsReserved, 0)
          .toFixed(2)
      );
      await params.persist();
    } else {
      // Still running on Kie.ai — keep "submitted" status so poll loop picks it up without re-submitting!
      clip.status = "submitted";
      clip.updatedAt = new Date().toISOString();
      await params.persist();
    }
  }
}

export async function runCinematicVideoPipeline(
  input: RunCinematicPipelineInput,
  deps: CinematicPipelineDeps
): Promise<RunCinematicPipelineResult> {
  const autoCreatedWorkDir = !input.workDir;
  const workDir =
    input.workDir ??
    fs.mkdtempSync(path.join(os.tmpdir(), `tropiad-cinematic-${input.postId.slice(0, 8)}-`));
  fs.mkdirSync(workDir, { recursive: true });

  const referenceProvider =
    deps.referenceProvider ?? new CloudflareFreeReferenceProvider();
  const kieProvider = deps.kieProvider ?? new KieSeedanceProFastProvider();
  const voiceoverProvider =
    deps.voiceoverProvider ?? new KokoroLocalVoiceProvider();
  const musicTrack =
    deps.musicTrack !== undefined ? deps.musicTrack : resolveLicensedMusicTrack();
  const assembler = deps.assembler ?? assembleCinematicCommercial;
  const pollIntervalMs = deps.pollIntervalMs ?? 5000;
  const maxPollAttempts = deps.maxPollAttempts ?? 72;
  const storagePrefix = defaultStoragePrefix(
    input.companyId,
    input.postId,
    input.jobId
  );

  // Determine revision mode & initialize or resume durable metrics
  const existingClipsSucceeded = (input.existingMetrics?.clips ?? []).some(
    (c) => c.status === "succeeded" && (c.clipStoragePath || c.clipLocalPath)
  );
  const requestedReassemble =
    input.existingMetrics?.revisionMode === "reassemble";
  const revisionScope = requestedReassemble
    ? {
        mode: "reassemble" as const,
        reusesExistingFootage: true,
        requiresNewKieCredits: false,
        reason:
          "Zero-additional-cost reassembly from persisted storyboard, footage clips, narration, and licensed music.",
      }
    : input.editFeedback
      ? classifyVideoRevisionScope(input.editFeedback, {
          hasExistingClips: existingClipsSucceeded,
          retryAuthorized: input.retryAuthorized,
        })
      : {
          mode: input.existingMetrics?.revisionMode ?? ("full" as const),
          reusesExistingFootage: false,
          requiresNewKieCredits: true,
          reason: "Standard cinematic production.",
        };

  const metrics: CinematicJobMetrics = input.existingMetrics
    ? {
        ...input.existingMetrics,
        engine: CINEMATIC_VIDEO_ENGINE,
        revisionMode: revisionScope.mode,
        budget: {
          ...input.existingMetrics.budget,
          retryAuthorized:
            input.retryAuthorized === true ||
            input.existingMetrics.budget.retryAuthorized === true,
          retryAuthorizedBy:
            input.retryAuthorizedBy ??
            input.existingMetrics.budget.retryAuthorizedBy,
          retryAuthorizedAt:
            input.retryAuthorized
              ? new Date().toISOString()
              : input.existingMetrics.budget.retryAuthorizedAt,
        },
        updatedAt: new Date().toISOString(),
      }
    : createInitialCinematicMetrics({
        runId: input.runId,
        revisionMode: revisionScope.mode,
        retryAuthorized: input.retryAuthorized,
        retryAuthorizedBy: input.retryAuthorizedBy,
        campaignCreditLimit: resolveCampaignCreditLimit(),
        voiceConfig: input.voiceConfig,
      });

  if (musicTrack) {
    metrics.artifacts.musicTrackId = musicTrack.id;
    metrics.artifacts.musicTitle = `${musicTrack.title} by ${musicTrack.composer}`;
    metrics.artifacts.musicLicense = `${musicTrack.license} (ISRC ${musicTrack.isrc})`;
  }

  let storyboard: CinematicStoryboard | null = input.existingStoryboard ?? null;

  const persist = async (errorMessage?: string | null) => {
    metrics.updatedAt = new Date().toISOString();
    if (errorMessage !== undefined) metrics.lastError = errorMessage;
    await deps.jobRepo.saveProgress({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      metrics,
      storyboard,
      errorMessage: errorMessage ?? null,
    });
  };

  /**
   * Renew the video render job lease periodically during long-running local
   * operations (Kokoro TTS, FFmpeg assembly, large MP4 upload) so valid active
   * work never loses its lease or appears stalled. If renewal fails because
   * another worker legitimately took over, fail fast on the next checkpoint.
   */
  const withLeaseHeartbeat = async <T>(
    stageName: string,
    fn: () => Promise<T>,
    intervalMs = 60_000
  ): Promise<T> => {
    let leaseLostDuringStage = false;
    const timer =
      typeof deps.jobRepo.renewLease === "function"
        ? setInterval(() => {
            void deps.jobRepo
              .renewLease!({
                jobId: input.jobId,
                leaseToken: input.leaseToken,
                leaseSeconds: 300,
              })
              .then((ok) => {
                if (!ok) {
                  leaseLostDuringStage = true;
                  console.warn(
                    `[cinematic-pipeline] Lease renewal returned false during ${stageName} for job ${input.jobId}`
                  );
                }
              })
              .catch((err) => {
                console.warn(
                  `[cinematic-pipeline] Transient lease renewal error during ${stageName} for job ${input.jobId}:`,
                  err instanceof Error ? err.message : err
                );
              });
          }, intervalMs)
        : null;
    try {
      const value = await fn();
      if (leaseLostDuringStage) {
        throw new LeaseLostError(
          input.jobId,
          input.leaseToken,
          `Video render job ${input.jobId} lost lease ownership during ${stageName}.`
        );
      }
      return value;
    } finally {
      if (timer) clearInterval(timer);
    }
  };

  try {
    // ------------------------------------------------------------------
    // Stage 1: Storyboard (resume if already persisted!)
    // ------------------------------------------------------------------
    if (
      storyboard &&
      revisionScope.mode === "captions_only" &&
      input.editFeedback?.trim()
    ) {
      storyboard = applyCaptionOnlyFeedback(storyboard, input.editFeedback);
      await persist(null);
    }

    if (!storyboard) {
      if (revisionScope.mode === "reassemble") {
        throw new Error(
          "Zero-cost reassembly requires an existing persisted storyboard; refusing to invoke Claude."
        );
      }
      metrics.stage = "storyboard";
      await persist(null);
      const sbResult = await generateCinematicStoryboard(
        {
          companyName: input.companyName,
          platform: input.platform,
          concept: input.concept,
          caption: input.caption,
          contentCategory: input.contentCategory,
          headline: input.headline,
          supportingText: input.supportingText,
          callToAction: input.callToAction,
          campaignAngle: input.campaignAngle,
          targetAudience: input.targetAudience,
          product: input.product,
          promotion: input.promotion,
          isOverstock: input.isOverstock,
          existingClaudeUsd: metrics.expenditure.claudeUsd,
          maxClaudeUsd: metrics.budget.claudeMaxUsd,
        },
        deps.claudeInvoker
      );
      storyboard = sbResult.storyboard;
      metrics.expenditure.claudeUsd = Number(
        (metrics.expenditure.claudeUsd + sbResult.claudeUsd).toFixed(5)
      );
      metrics.artifacts.storyboardPersisted = true;

      // Align clip checkpoint array to exact ai_video scene numbers
      const aiScenes = storyboard.scenes.filter((s) => s.type === "ai_video");
      if (metrics.clips.length !== aiScenes.length) {
        const now = new Date().toISOString();
        metrics.clips = aiScenes.map((s) => ({
          sceneNumber: s.scene_number,
          status: "pending",
          taskId: null,
          refImageUrl: null,
          refStoragePath: null,
          clipStoragePath: null,
          clipLocalPath: null,
          creditsReserved: 0,
          creditsConsumed: 0,
          balanceBefore: null,
          balanceAfter: null,
          costTimeSec: null,
          attempts: 0,
          error: null,
          updatedAt: now,
        }));
      }
      await persist(null);
    }

    const aiScenes = storyboard.scenes.filter((s) => s.type === "ai_video");
    const clipPathsByScene = new Map<number, string>();

    // Restore already-succeeded clips from local disk or Supabase Storage (restart recovery & targeted revisions!)
    for (const clip of metrics.clips) {
      if (clip.status !== "succeeded") continue;
      const localTarget = path.join(workDir, `scene-${clip.sceneNumber}.mp4`);
      if (clip.clipLocalPath && fs.existsSync(clip.clipLocalPath)) {
        clipPathsByScene.set(clip.sceneNumber, clip.clipLocalPath);
      } else if (clip.clipStoragePath) {
        const ok = await deps.artifactStore.downloadFile(
          clip.clipStoragePath,
          localTarget
        );
        if (ok && fs.existsSync(localTarget)) {
          clip.clipLocalPath = localTarget;
          clipPathsByScene.set(clip.sceneNumber, localTarget);
        }
      }
    }

    const skipVideoGeneration =
      revisionScope.reusesExistingFootage &&
      clipPathsByScene.size >= aiScenes.length;

    if (revisionScope.mode === "reassemble" && !skipVideoGeneration) {
      throw new Error(
        `Zero-cost reassembly requires all ${aiScenes.length} persisted video clips (found ${clipPathsByScene.size}); refusing to invoke paid footage providers.`
      );
    }

    if (!skipVideoGeneration) {
      // ------------------------------------------------------------------
      // Stage 2: Reference Images (Cloudflare free tier — skip already persisted!)
      // ------------------------------------------------------------------
      metrics.stage = "reference_images";
      await persist(null);

      const refPathsByScene = new Map<number, string>();
      for (const scene of aiScenes) {
        const checkpoint = metrics.clips.find(
          (c) => c.sceneNumber === scene.scene_number
        );
        if (!checkpoint) continue;

        // If clip already succeeded, we don't even need to regenerate its reference image!
        if (
          checkpoint.status === "succeeded" &&
          clipPathsByScene.has(scene.scene_number)
        ) {
          continue;
        }

        const localRef = path.join(workDir, `ref-scene-${scene.scene_number}.png`);
        if (checkpoint.refStoragePath) {
          const downloaded = await deps.artifactStore.downloadFile(
            checkpoint.refStoragePath,
            localRef
          );
          if (downloaded && fs.existsSync(localRef)) {
            refPathsByScene.set(scene.scene_number, localRef);
            continue;
          }
        }

        const generated = await referenceProvider.generateReferenceImage({
          prompt:
            scene.reference_image_prompt ??
            scene.visual_description,
          sceneNumber: scene.scene_number,
          outputPath: localRef,
        });
        const refStoragePath = `${storagePrefix}/refs/scene-${scene.scene_number}.png`;
        const uploadedRef = await deps.artifactStore.uploadFile({
          storagePath: refStoragePath,
          localPath: generated.outputPath,
          contentType: "image/png",
        });

        checkpoint.refStoragePath = uploadedRef.storagePath;
        checkpoint.refImageUrl = uploadedRef.publicUrl;
        checkpoint.updatedAt = new Date().toISOString();
        metrics.expenditure.cloudflareNeurons = Number(
          (
            metrics.expenditure.cloudflareNeurons + generated.estimatedNeurons
          ).toFixed(2)
        );
        refPathsByScene.set(scene.scene_number, generated.outputPath);
        await persist(null);
      }

      // ------------------------------------------------------------------
      // Stage 3: Kie.ai Seedance 1.0 Pro Fast (STRICTLY SEQUENTIAL + CREDIT-VERIFIED)
      // ------------------------------------------------------------------
      metrics.stage = "video_clips";
      await persist(null);

      // First reconcile any previously submitted/uncertain tasks after a restart!
      await reconcileUncertainClips({
        metrics,
        kieProvider,
        artifactStore: deps.artifactStore,
        storagePrefix,
        workDir,
        persist: () => persist(null),
      });

      // Populate any clip resolved by reconciliation
      for (const clip of metrics.clips) {
        if (clip.status === "succeeded" && clip.clipLocalPath) {
          clipPathsByScene.set(clip.sceneNumber, clip.clipLocalPath);
        }
      }

      for (const scene of aiScenes) {
        const clip = metrics.clips.find(
          (c) => c.sceneNumber === scene.scene_number
        ) as CinematicClipCheckpoint | undefined;
        if (!clip) continue;
        if (
          clip.status === "succeeded" &&
          clipPathsByScene.has(scene.scene_number)
        ) {
          continue;
        }

        let taskId = clip.taskId;
        let balanceBefore: number | null = clip.balanceBefore;

        if (clip.status !== "submitted" || !taskId) {
          // Verify live pricing, balance, job cap, and campaign cap BEFORE submission!
          balanceBefore = await kieProvider.getCreditBalance();
          if (metrics.expenditure.balanceBefore == null) {
            metrics.expenditure.balanceBefore = balanceBefore;
          }
          const campaignCommitted =
            await deps.jobRepo.getCampaignCommittedCredits(input.runId);
          const isRetry = clip.attempts > 0;
          const check = validateKieClipSubmission({
            model: kieProvider.model,
            resolution: KIE_CLIP_RESOLUTION,
            durationSec: KIE_CLIP_DURATION_SEC,
            expectedCreditsPerClip: kieProvider.expectedCreditsPerClip,
            liveBalanceCredits: balanceBefore,
            metrics,
            campaignCreditsCommitted: campaignCommitted,
            isRetry,
          });
          if (!check.allowed) {
            throw new Error(check.reason);
          }

          // Reserve credits durably BEFORE calling createTask
          clip.creditsReserved = check.creditsToReserve;
          clip.balanceBefore = balanceBefore;
          clip.attempts += 1;
          metrics.expenditure.reservedKieCredits = Number(
            metrics.clips
              .reduce((sum, c) => sum + c.creditsReserved, 0)
              .toFixed(2)
          );
          await persist(null);

          const refPath = refPathsByScene.get(scene.scene_number);
          if (!refPath || !fs.existsSync(refPath)) {
            throw new Error(
              `Missing reference image for Scene ${scene.scene_number} before Kie.ai upload.`
            );
          }
          const uploadedUrl = await kieProvider.uploadReferenceImage(
            refPath,
            `${input.postId.slice(0, 8)}-scene-${scene.scene_number}.png`
          );

          try {
            const created = await kieProvider.createVideoTask({
              imageUrl: uploadedUrl,
              prompt: `${scene.video_motion_prompt ?? scene.visual_description}. Smooth steady camera, realistic lighting and physics, no text, no logos.`,
              resolution: KIE_CLIP_RESOLUTION,
              durationSec: KIE_CLIP_DURATION_SEC,
            });
            taskId = created.taskId;
            clip.taskId = taskId;
            clip.status = "submitted";
            clip.error = null;
            await persist(null);
          } catch (submitErr) {
            // Mark uncertain if network error occurred during submission; release reservation only on clear 4xx refusal
            const msg =
              submitErr instanceof Error ? submitErr.message : String(submitErr);
            const isDefiniteRefusal = /code=4\d\d|400|401|402|422/i.test(msg);
            clip.status = isDefiniteRefusal ? "failed" : "uncertain";
            if (isDefiniteRefusal) {
              clip.creditsReserved = 0;
              metrics.expenditure.reservedKieCredits = Number(
                metrics.clips
                  .reduce((sum, c) => sum + c.creditsReserved, 0)
                  .toFixed(2)
              );
            }
            clip.error = msg;
            await persist(msg);
            throw submitErr;
          }
        }

        // Poll Kie.ai task until success or fail
        let completedRecord = null;
        for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
          if (attempt > 0 && pollIntervalMs > 0) {
            await sleep(pollIntervalMs);
          }
          const rec = await kieProvider.getTaskStatus(taskId);
          if (rec.state === "success") {
            completedRecord = rec;
            break;
          }
          if (rec.state === "fail") {
            clip.status = "failed";
            clip.creditsReserved = 0;
            clip.error = `Kie.ai clip ${scene.scene_number} failed (${rec.failCode ?? "error"}): ${rec.failMsg ?? "unknown"}`;
            metrics.expenditure.reservedKieCredits = Number(
              metrics.clips
                .reduce((sum, c) => sum + c.creditsReserved, 0)
                .toFixed(2)
            );
            await persist(clip.error);
            throw new Error(clip.error);
          }
        }

        if (!completedRecord || !completedRecord.videoUrl) {
          clip.status = "uncertain";
          clip.error = `Kie.ai task ${taskId} timed out before completion. Reconcile before retrying.`;
          await persist(clip.error);
          throw new Error(clip.error);
        }

        const balanceAfter = await kieProvider.getCreditBalance();
        const measuredDelta =
          balanceBefore != null
            ? Number(Math.max(0, balanceBefore - balanceAfter).toFixed(2))
            : completedRecord.creditsConsumedApi ?? KIE_PUBLISHED_CREDITS_PER_CLIP;

        const localClipPath = path.join(workDir, `scene-${scene.scene_number}.mp4`);
        await kieProvider.downloadVideo(completedRecord.videoUrl, localClipPath);
        const clipStoragePath = `${storagePrefix}/clips/scene-${scene.scene_number}.mp4`;
        await deps.artifactStore.uploadFile({
          storagePath: clipStoragePath,
          localPath: localClipPath,
          contentType: "video/mp4",
        });

        clip.status = "succeeded";
        clip.clipLocalPath = localClipPath;
        clip.clipStoragePath = clipStoragePath;
        clip.balanceAfter = balanceAfter;
        clip.creditsReserved = 0;
        clip.creditsConsumed = measuredDelta;
        clip.costTimeSec = completedRecord.costTimeSec;
        clip.error = null;
        clip.updatedAt = new Date().toISOString();

        metrics.expenditure.actualKieCredits = Number(
          metrics.clips
            .reduce((sum, c) => sum + c.creditsConsumed, 0)
            .toFixed(2)
        );
        metrics.expenditure.reservedKieCredits = Number(
          metrics.clips
            .reduce((sum, c) => sum + c.creditsReserved, 0)
            .toFixed(2)
        );
        metrics.expenditure.balanceAfter = balanceAfter;
        clipPathsByScene.set(scene.scene_number, localClipPath);
        await persist(null);

        if (measuredDelta > KIE_PUBLISHED_CREDITS_PER_CLIP + 0.5) {
          throw new Error(
            `Unexpected Kie.ai charge on Scene ${scene.scene_number}: expected <=${KIE_PUBLISHED_CREDITS_PER_CLIP} credits, measured ${measuredDelta}. Halting immediately.`
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // Stage 4: Local Kokoro Narration (free CPU TTS — reused across revisions & recovery resumes!)
    // ------------------------------------------------------------------
    metrics.stage = "narration";
    await persist(null);

    const narrationWavByScene = new Map<number, string>();
    const shouldReuseNarration =
      revisionScope.mode !== "voiceover_only";
    const reusedSourcePrefix = metrics.artifacts.reusedFootageFromJobId
      ? defaultStoragePrefix(
          input.companyId,
          input.postId,
          metrics.artifacts.reusedFootageFromJobId
        )
      : null;

    await withLeaseHeartbeat("narration", async () => {
      for (const scene of storyboard!.scenes) {
        const localWav = path.join(workDir, `line-${scene.scene_number}.wav`);
        const wavStoragePath = `${storagePrefix}/audio/line-${scene.scene_number}.wav`;
        if (shouldReuseNarration) {
          if (fs.existsSync(localWav)) {
            narrationWavByScene.set(scene.scene_number, localWav);
            continue;
          }
          const dl = await deps.artifactStore.downloadFile(wavStoragePath, localWav);
          if (dl && fs.existsSync(localWav)) {
            narrationWavByScene.set(scene.scene_number, localWav);
            continue;
          }
          if (reusedSourcePrefix && reusedSourcePrefix !== storagePrefix) {
            const sourceWavPath = `${reusedSourcePrefix}/audio/line-${scene.scene_number}.wav`;
            const dlSource = await deps.artifactStore.downloadFile(
              sourceWavPath,
              localWav
            );
            if (dlSource && fs.existsSync(localWav)) {
              narrationWavByScene.set(scene.scene_number, localWav);
              continue;
            }
          }
        }

        const synth = await voiceoverProvider.synthesizeLine({
          text: scene.narration,
          outputPath: localWav,
          config: input.voiceConfig,
        });
        await deps.artifactStore.uploadFile({
          storagePath: wavStoragePath,
          localPath: synth.outputPath,
          contentType: "audio/wav",
        });
        narrationWavByScene.set(scene.scene_number, synth.outputPath);
      }
    });

    // ------------------------------------------------------------------
    // Stage 5 & 6: Final Assembly, Audio Mastering & Technical Validation
    // ------------------------------------------------------------------
    metrics.stage = "assembly";
    await persist(null);

    const logoPath =
      input.logoPath ?? path.resolve(process.cwd(), "public/tbc-logo.png");
    const assembled = await withLeaseHeartbeat("assembly", () =>
      assembler({
        workDir,
        storyboard: storyboard!,
        clipPathsByScene,
        narrationWavByScene,
        product: input.product,
        productImageBuffer: input.productImageBuffer,
        promotion: input.promotion,
        logoPath,
        musicTrack,
      })
    );

    metrics.stage = "validation";
    metrics.validation = assembled.validation;
    await persist(null);

    if (!assembled.validation.checksPassed) {
      throw new Error(
        `Cinematic video failed technical validation: ${assembled.validation.errors.join("; ")}`
      );
    }

    // ------------------------------------------------------------------
    // Stage 7: Upload Mastered MP4, Thumbnail & Narration Master
    // ------------------------------------------------------------------
    metrics.stage = "uploading";
    await persist(null);

    const stamp = Date.now();
    const { mp4Upload, thumbUpload, narUpload } = await withLeaseHeartbeat(
      "uploading",
      async () => {
        const mp4 = await deps.artifactStore.uploadFile({
          storagePath: `${input.companyId}/${input.postId}/cinematic-${stamp}.mp4`,
          localPath: assembled.mp4Path,
          contentType: "video/mp4",
        });
        const thumb = await deps.artifactStore.uploadFile({
          storagePath: `${input.companyId}/${input.postId}/cinematic-${stamp}-thumb.jpg`,
          localPath: assembled.thumbPath,
          contentType: "image/jpeg",
        });
        const nar = await deps.artifactStore.uploadFile({
          storagePath: `${storagePrefix}/audio/narration-master.wav`,
          localPath: assembled.narrationPath,
          contentType: "audio/wav",
        });
        return { mp4Upload: mp4, thumbUpload: thumb, narUpload: nar };
      }
    );

    storyboard.total_duration_sec = assembled.validation.durationSec;
    metrics.artifacts.outputStoragePath = mp4Upload.storagePath;
    metrics.artifacts.thumbStoragePath = thumbUpload.storagePath;
    metrics.artifacts.narrationStoragePath = narUpload.storagePath;
    metrics.artifacts.narrationLocalPath = assembled.narrationPath;
    metrics.stage = "ready";
    metrics.lastError = null;

    await deps.jobRepo.finishJob({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      state: "ready",
      metrics,
      outputStoragePath: mp4Upload.storagePath,
      thumbStoragePath: thumbUpload.storagePath,
      errorMessage: null,
    });

    return {
      status: "ready",
      storyboard,
      metrics,
      videoUrl: mp4Upload.publicUrl,
      thumbUrl: thumbUpload.publicUrl,
      validation: assembled.validation,
      captionCues: assembled.captionCues,
      errorMessage: null,
    };
  } catch (err) {
    // Stale-worker fencing: if this worker lost lease ownership, NEVER overwrite
    // the job row to `failed` — a newer worker may now own and advance it.
    if (err instanceof LeaseLostError) {
      return {
        status: "failed",
        storyboard,
        metrics,
        videoUrl: null,
        thumbUrl: null,
        validation: metrics.validation,
        captionCues: [],
        errorMessage: err.message,
        leaseLost: true,
      };
    }

    const message =
      err instanceof Error ? err.message : "Cinematic video production failed.";
    (metrics as CinematicJobMetrics & { failedStage?: string }).failedStage =
      metrics.stage;
    metrics.stage = "failed";
    metrics.lastError = message;
    await deps.jobRepo.finishJob({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      state: "failed",
      metrics,
      errorMessage: message.slice(0, 500),
    });
    return {
      status: "failed",
      storyboard,
      metrics,
      videoUrl: null,
      thumbUrl: null,
      validation: metrics.validation,
      captionCues: [],
      errorMessage: message,
    };
  } finally {
    if (autoCreatedWorkDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Non-fatal cleanup on serverless /tmp
      }
    }
  }
}

export { sumCampaignCommittedCredits };
