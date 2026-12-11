import { z } from "zod";

export const CINEMATIC_VIDEO_ENGINE = "cinematic-kie" as const;

/** Active non-queued states where a dedicated worker holds a lease on ads.video_render_jobs. */
export const CINEMATIC_IN_PROGRESS_JOB_STATES = [
  "planning",
  "composing_scenes",
  "rendering",
  "validating",
  "uploading",
] as const;

/** All non-terminal states for an enqueued or actively executing cinematic render job. */
export const CINEMATIC_ACTIVE_JOB_STATES = [
  "pending",
  ...CINEMATIC_IN_PROGRESS_JOB_STATES,
] as const;
export const KIE_DEFAULT_MODEL = "bytedance/v1-pro-fast-image-to-video" as const;
export const KIE_CLIP_RESOLUTION = "720p" as const;
export const KIE_CLIP_DURATION_SEC = 5 as const;
export const KIE_PUBLISHED_CREDITS_PER_CLIP = 16 as const;
export const KIE_MAX_INITIAL_CLIPS = 4 as const;
export const KIE_STANDARD_BUDGET_CREDITS = 64 as const;
export const KIE_ABSOLUTE_MAX_CREDITS = 80 as const;
export const CLAUDE_MAX_STORYBOARD_USD = 0.25 as const;
export const DEFAULT_CAMPAIGN_CREDIT_LIMIT = 256 as const;

export const cinematicAdCategorySchema = z.enum([
  "lifestyle",
  "educational",
  "technical",
  "product",
  "promotional",
  "seasonal",
  "fleet",
  "overstock",
]);
export type CinematicAdCategory = z.infer<typeof cinematicAdCategorySchema>;

export const cinematicSceneTypeSchema = z.enum([
  "ai_video",
  "product_hero",
  "brand_closing",
]);

export const cinematicSceneSchema = z.object({
  scene_number: z.number().int().min(1).max(8),
  type: cinematicSceneTypeSchema,
  title: z.string().min(1).max(160),
  duration_sec: z.number().min(2).max(10),
  narrative_purpose: z.string().min(1).max(500),
  visual_description: z.string().min(1).max(1200),
  camera_direction: z.string().min(1).max(800),
  reference_image_prompt: z.string().max(2500).nullable(),
  video_motion_prompt: z.string().max(2500).nullable(),
  authentic_product_placement: z.string().min(1).max(1200),
  narration: z.string().min(1).max(600),
  captions: z.array(z.string().min(1).max(90)).max(3),
  transition_out: z.enum(["crossfade", "smooth_cut", "fade_black", "smoothleft"]),
  transition_duration_sec: z.number().min(0).max(1.2).default(0.35),
});
export type CinematicScene = z.infer<typeof cinematicSceneSchema>;

export const cinematicStoryboardSchema = z.object({
  engine: z.literal(CINEMATIC_VIDEO_ENGINE).default(CINEMATIC_VIDEO_ENGINE),
  title: z.string().min(1).max(180),
  category: cinematicAdCategorySchema.default("product"),
  product: z
    .object({
      sku: z.string().nullable().default(null),
      name: z.string().nullable().default(null),
      verified_specs: z.array(z.string()).default([]),
    })
    .nullable()
    .default(null),
  creative_concept: z.string().min(1).max(1200),
  visual_continuity_bible: z.object({
    vehicle: z.string().min(1).max(600),
    protagonist: z.string().min(1).max(600),
    setting_and_lighting: z.string().min(1).max(800),
  }),
  audio_direction: z.object({
    voice_profile: z.string().min(1).max(500),
    music_direction: z.string().min(1).max(600),
    sfx_cues: z
      .array(
        z.object({
          time_sec: z.number().min(0).max(35),
          description: z.string().min(1).max(240),
        })
      )
      .default([]),
  }),
  scenes: z.array(cinematicSceneSchema).min(5).max(8),
  closing_cta: z.object({
    headline: z.string().min(1).max(120),
    cta_text: z.string().min(1).max(180),
    tagline: z.string().min(1).max(140),
  }),
  total_duration_sec: z.number().min(24).max(32).optional(),
});
export type CinematicStoryboard = z.infer<typeof cinematicStoryboardSchema>;

export type CinematicStage =
  | "queued"
  | "storyboard"
  | "reference_images"
  | "video_clips"
  | "narration"
  | "assembly"
  | "validation"
  | "uploading"
  | "ready"
  | "failed";

export type CinematicRevisionMode =
  | "full"
  | "captions_only"
  | "voiceover_only"
  | "music_only"
  | "product_cta_only"
  | "footage_retry"
  | "reassemble";

export type CinematicClipStatus =
  | "pending"
  | "submitted"
  | "uncertain"
  | "succeeded"
  | "failed";

export type CinematicClipCheckpoint = {
  sceneNumber: number;
  status: CinematicClipStatus;
  taskId: string | null;
  refImageUrl: string | null;
  refStoragePath: string | null;
  clipStoragePath: string | null;
  clipLocalPath: string | null;
  creditsReserved: number;
  creditsConsumed: number;
  balanceBefore: number | null;
  balanceAfter: number | null;
  costTimeSec: number | null;
  attempts: number;
  error: string | null;
  updatedAt: string;
};

export type CinematicValidationReport = {
  outputPath: string;
  thumbPath: string | null;
  fileSizeBytes: number;
  durationSec: number;
  movingFootageSec: number;
  width: number;
  height: number;
  fps: number;
  hasVideoStream: boolean;
  hasAudioStream: boolean;
  checksPassed: boolean;
  errors: string[];
  validatedAt: string;
};

export type CinematicJobMetrics = {
  engine: typeof CINEMATIC_VIDEO_ENGINE;
  provider: "kie.ai";
  model: string;
  voiceEngine: "kokoro" | "authorized_brand_voice";
  voiceId: string;
  stage: CinematicStage;
  revisionMode: CinematicRevisionMode;
  runId: string | null;
  budget: {
    standardCreditLimit: number;
    absoluteCreditLimit: number;
    campaignCreditLimit: number;
    claudeMaxUsd: number;
    retryAuthorized: boolean;
    retryAuthorizedBy: string | null;
    retryAuthorizedAt: string | null;
  };
  expenditure: {
    estimatedKieCredits: number;
    reservedKieCredits: number;
    actualKieCredits: number;
    balanceBefore: number | null;
    balanceAfter: number | null;
    claudeUsd: number;
    cloudflareNeurons: number;
    cloudflareFreeOnly: boolean;
  };
  clips: CinematicClipCheckpoint[];
  artifacts: {
    storyboardPersisted: boolean;
    narrationStoragePath: string | null;
    narrationLocalPath: string | null;
    musicTrackId: string;
    musicTitle: string;
    musicLicense: string;
    outputStoragePath: string | null;
    thumbStoragePath: string | null;
    reusedFootageFromJobId?: string | null;
    previousOutputs?: Array<{
      mediaProvider: string | null;
      videoUrl: string | null;
      imageUrl: string | null;
      preservedAt: string;
    }>;
  };
  validation: CinematicValidationReport | null;
  lastError: string | null;
  updatedAt: string;
};

export type VoiceoverConfig = {
  engine: "kokoro" | "authorized_brand_voice";
  voice: string;
  speed: number;
  pronunciationMap: Record<string, string>;
};

export const DEFAULT_VOICEOVER_CONFIG: VoiceoverConfig = {
  engine: "kokoro",
  voice: "af_heart",
  speed: 1.04,
  pronunciationMap: {
    "DIN-66": "D-I-N sixty-six",
    "DIN66": "D-I-N sixty-six",
    "17PL": "seventeen-plate",
    "12V": "twelve-volt",
    "EVs": "E-Vees",
    "EV": "E-V",
    "GAC": "G-A-C",
    "ECONO": "Econo",
    "CCA": "C-C-A",
    "AGM": "A-G-M",
    "EFB": "E-F-B",
    "DOT4": "D-O-T four",
  },
};

export function createInitialCinematicMetrics(params: {
  runId?: string | null;
  revisionMode?: CinematicRevisionMode;
  retryAuthorized?: boolean;
  retryAuthorizedBy?: string | null;
  campaignCreditLimit?: number;
  voiceConfig?: Partial<VoiceoverConfig>;
  aiSceneNumbers?: number[];
}): CinematicJobMetrics {
  const now = new Date().toISOString();
  const sceneNumbers = params.aiSceneNumbers ?? [1, 2, 3, 4];
  const estimatedCredits =
    params.revisionMode &&
    params.revisionMode !== "full" &&
    params.revisionMode !== "footage_retry"
      ? 0
      : Math.min(sceneNumbers.length, KIE_MAX_INITIAL_CLIPS) *
        KIE_PUBLISHED_CREDITS_PER_CLIP;

  return {
    engine: CINEMATIC_VIDEO_ENGINE,
    provider: "kie.ai",
    model: KIE_DEFAULT_MODEL,
    voiceEngine: params.voiceConfig?.engine ?? DEFAULT_VOICEOVER_CONFIG.engine,
    voiceId: params.voiceConfig?.voice ?? DEFAULT_VOICEOVER_CONFIG.voice,
    stage: "queued",
    revisionMode: params.revisionMode ?? "full",
    runId: params.runId ?? null,
    budget: {
      standardCreditLimit: KIE_STANDARD_BUDGET_CREDITS,
      absoluteCreditLimit: KIE_ABSOLUTE_MAX_CREDITS,
      campaignCreditLimit:
        params.campaignCreditLimit ?? DEFAULT_CAMPAIGN_CREDIT_LIMIT,
      claudeMaxUsd: CLAUDE_MAX_STORYBOARD_USD,
      retryAuthorized: params.retryAuthorized === true,
      retryAuthorizedBy: params.retryAuthorizedBy ?? null,
      retryAuthorizedAt: params.retryAuthorized ? now : null,
    },
    expenditure: {
      estimatedKieCredits: estimatedCredits,
      reservedKieCredits: 0,
      actualKieCredits: 0,
      balanceBefore: null,
      balanceAfter: null,
      claudeUsd: 0,
      cloudflareNeurons: 0,
      cloudflareFreeOnly: true,
    },
    clips: sceneNumbers.map((sceneNumber) => ({
      sceneNumber,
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
    })),
    artifacts: {
      storyboardPersisted: false,
      narrationStoragePath: null,
      narrationLocalPath: null,
      musicTrackId: "incompetech-inspired",
      musicTitle: "Inspired by Kevin MacLeod",
      musicLicense: "CC BY 4.0 (ISRC USUAN1600022)",
      outputStoragePath: null,
      thumbStoragePath: null,
    },
    validation: null,
    lastError: null,
    updatedAt: now,
  };
}
