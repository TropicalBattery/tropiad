import type { ContentUxStatus } from "@/lib/content/status";
import type { Post } from "@/lib/supabase/types";

/**
 * Meaningful production stages for UX — derived from persisted post/job state.
 * Cinematic videos use the exact 9-stage cinematic pipeline; V3 videos keep their
 * V3 stages; images and carousels keep format-specific stages.
 */
export type ProductionStageId =
  | "queued"
  | "preparing_brief"
  | "writing_caption"
  | "selecting_assets"
  | "generating_background"
  | "composing_artwork"
  | "preparing_slide_plan"
  | "producing_carousel_slides"
  | "validating_carousel"
  | "preparing_storyboard"
  | "composing_scenes"
  | "rendering_video"
  | "cinematic_storyboard"
  | "cinematic_reference_images"
  | "cinematic_moving_footage"
  | "cinematic_voiceover"
  | "cinematic_assembly"
  | "cinematic_validation"
  | "cinematic_uploading"
  | "validating_media"
  | "uploading_media"
  | "ready_for_review"
  | "paused_demo"
  | "failed"
  | "stalled"
  /** @deprecated Prefer composing_artwork */
  | "generating_artwork"
  /** @deprecated Prefer queued / preparing_storyboard */
  | "preparing"
  /** @deprecated Prefer rendering_video */
  | "generating_video"
  /** @deprecated Prefer validating/uploading */
  | "applying_branding";

export type ProductionStageStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed";

export type ProductionStageView = {
  id: ProductionStageId;
  label: string;
  active: boolean;
  complete: boolean;
  status: ProductionStageStatus;
};

export type ProductionStage = ProductionStageView;

export type VideoRenderJobSnapshot = {
  id?: string | null;
  state?: string | null;
  engine?: string | null;
  leaseToken?: string | null;
  leaseExpiresAt?: string | null;
  attemptCount?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  errorMessage?: string | null;
};

export type VideoRenderJobSummary = {
  id?: string | null;
  state?: string | null;
  engine?: string | null;
  leaseToken?: string | null;
  leaseExpiresAt?: string | null;
  attemptCount?: number | null;
  errorMessage?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  metrics?: Record<string, unknown> | null;
};

export type PostWithProductionState = Post & {
  latest_video_job?: VideoRenderJobSummary | VideoRenderJobSnapshot | null;
};

export type VideoExpenditureSummary = {
  estimatedCredits: number;
  reservedCredits: number;
  confirmedCredits: number;
  uncertainCredits: number;
  reconciliationPending: boolean;
  completedClips: number;
  totalClips: number;
  perVideoLimit: number;
  remainingVideoCredits: number;
  campaignLimit: number;
  campaignCommittedCredits: number | null;
  remainingCampaignCredits: number | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  claudeUsd: number | null;
};

export type ProductionProgressSnapshot = {
  stages: ProductionStageView[];
  activeStageId: ProductionStageId | null;
  currentOperation: string;
  health: "active" | "queued" | "stalled" | "failed" | "complete" | "paused";
  startedAt: string | null;
  elapsedMs: number | null;
  lastActivityAt: string | null;
  recoveryHint: string | null;
  technicalDetail: string | null;
  hasActiveLease: boolean;
  leaseExpired: boolean;
  expenditure: VideoExpenditureSummary | null;
};

const STAGE_LABELS: Record<ProductionStageId, string> = {
  queued: "Queued",
  preparing_brief: "Preparing creative brief",
  writing_caption: "Writing caption",
  selecting_assets: "Selecting assets",
  generating_background: "Generating background",
  composing_artwork: "Composing artwork",
  preparing_slide_plan: "Preparing slide plan",
  producing_carousel_slides: "Producing individual slides",
  validating_carousel: "Validating carousel",
  preparing_storyboard: "Preparing storyboard",
  composing_scenes: "Composing scenes",
  rendering_video: "Rendering video",
  cinematic_storyboard: "Generating cinematic storyboard",
  cinematic_reference_images: "Generating reference images",
  cinematic_moving_footage: "Generating moving footage",
  cinematic_voiceover: "Generating voiceover",
  cinematic_assembly: "Assembling video, narration and music",
  cinematic_validation: "Validating rendered commercial",
  cinematic_uploading: "Uploading final media",
  validating_media: "Validating media",
  uploading_media: "Uploading media",
  ready_for_review: "Ready for review",
  paused_demo: "Automation paused (demo mode)",
  failed: "Failed",
  stalled: "Production stalled",
  generating_artwork: "Composing artwork",
  preparing: "Preparing content",
  generating_video: "Generating video",
  applying_branding: "Applying branding",
};

const VIDEO_STAGES: ProductionStageId[] = [
  "queued",
  "preparing_storyboard",
  "selecting_assets",
  "composing_scenes",
  "rendering_video",
  "validating_media",
  "uploading_media",
  "ready_for_review",
];

export const CINEMATIC_VIDEO_STAGES: ProductionStageId[] = [
  "queued",
  "cinematic_storyboard",
  "cinematic_reference_images",
  "cinematic_moving_footage",
  "cinematic_voiceover",
  "cinematic_assembly",
  "cinematic_validation",
  "cinematic_uploading",
  "ready_for_review",
];

const IMAGE_STAGES: ProductionStageId[] = [
  "queued",
  "preparing_brief",
  "writing_caption",
  "selecting_assets",
  "generating_background",
  "composing_artwork",
  "validating_media",
  "ready_for_review",
];

const CAROUSEL_STAGES: ProductionStageId[] = [
  "queued",
  "preparing_slide_plan",
  "selecting_assets",
  "producing_carousel_slides",
  "validating_carousel",
  "ready_for_review",
];

const ACTIVE_JOB_STATES = new Set([
  "pending",
  "composing_scenes",
  "rendering",
  "validating",
  "uploading",
]);

const PROCESSING_JOB_STATES = new Set([
  "composing_scenes",
  "rendering",
  "validating",
  "uploading",
]);

export function productionStagesForFormat(
  contentType: string,
  engine?: string | null
): ProductionStageId[] {
  const normalized = contentType.trim().toLowerCase();
  if (normalized === "video") {
    if (engine === "cinematic-kie") return [...CINEMATIC_VIDEO_STAGES];
    return [...VIDEO_STAGES];
  }
  if (normalized === "carousel") return [...CAROUSEL_STAGES];
  return [...IMAGE_STAGES];
}

function normalizeJobState(state: string | null | undefined): string | null {
  if (!state) return null;
  return state.trim().toLowerCase();
}

export type VideoJobLeaseEvaluation = {
  isActiveState: boolean;
  isProcessingState: boolean;
  hasValidLease: boolean;
  leaseExpired: boolean;
  isQueuedFresh: boolean;
  isAbandoned: boolean;
};

/**
 * Single authoritative evaluation of a persisted `video_render_jobs` lease.
 * Never treats an active state as genuinely running without a valid lease.
 */
export function evaluateVideoJobLease(
  job: Pick<
    VideoRenderJobSnapshot,
    "state" | "leaseToken" | "leaseExpiresAt" | "updatedAt" | "createdAt"
  > | null | undefined,
  nowMs = Date.now(),
  pendingGraceMs = 90_000
): VideoJobLeaseEvaluation {
  if (!job) {
    return {
      isActiveState: false,
      isProcessingState: false,
      hasValidLease: false,
      leaseExpired: false,
      isQueuedFresh: false,
      isAbandoned: false,
    };
  }

  const state = normalizeJobState(job.state);
  const isActiveState = Boolean(state && ACTIVE_JOB_STATES.has(state));
  const isProcessingState = Boolean(state && PROCESSING_JOB_STATES.has(state));

  if (!isActiveState) {
    return {
      isActiveState: false,
      isProcessingState: false,
      hasValidLease: false,
      leaseExpired: false,
      isQueuedFresh: false,
      isAbandoned: false,
    };
  }

  const leaseExpMs = job.leaseExpiresAt ? Date.parse(job.leaseExpiresAt) : Number.NaN;
  const hasValidLease = Boolean(
    job.leaseToken &&
      job.leaseExpiresAt &&
      !Number.isNaN(leaseExpMs) &&
      leaseExpMs > nowMs
  );
  const leaseExpired = Boolean(
    isProcessingState &&
      job.leaseExpiresAt &&
      !Number.isNaN(leaseExpMs) &&
      leaseExpMs <= nowMs
  );

  if (hasValidLease) {
    return {
      isActiveState: true,
      isProcessingState,
      hasValidLease: true,
      leaseExpired: false,
      isQueuedFresh: state === "pending",
      isAbandoned: false,
    };
  }

  const anchorIso = job.updatedAt ?? job.createdAt ?? null;
  const anchorMs = anchorIso ? Date.parse(anchorIso) : Number.NaN;
  const ageMs = !Number.isNaN(anchorMs) ? Math.max(0, nowMs - anchorMs) : 0;

  if (state === "pending") {
    const isAbandoned = !Number.isNaN(anchorMs) && ageMs >= pendingGraceMs;
    return {
      isActiveState: true,
      isProcessingState: false,
      hasValidLease: false,
      leaseExpired: false,
      isQueuedFresh: !isAbandoned,
      isAbandoned,
    };
  }

  // Processing state (`rendering`, `validating`, `uploading`, `composing_scenes`)
  // without a valid lease: either lease explicitly expired, or no lease token exists.
  const isAbandoned =
    leaseExpired ||
    !job.leaseToken ||
    (!Number.isNaN(anchorMs) && ageMs >= pendingGraceMs);

  return {
    isActiveState: true,
    isProcessingState: true,
    hasValidLease: false,
    leaseExpired: leaseExpired || isAbandoned,
    isQueuedFresh: false,
    isAbandoned,
  };
}

function storyboardPresent(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const board = raw as Record<string, unknown>;
  return (
    board.version === 2 ||
    Array.isArray(board.scenes) ||
    Array.isArray(board.layers)
  );
}

function mostRecentIso(values: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) continue;
    if (ms >= bestMs) {
      bestMs = ms;
      best = value;
    }
  }
  return best;
}

type RawCinematicMetrics = {
  engine?: string;
  stage?: string;
  revisionMode?: string;
  clips?: Array<{
    sceneNumber?: number;
    status?: string;
    taskId?: string | null;
    refStoragePath?: string | null;
    refImageUrl?: string | null;
    clipStoragePath?: string | null;
    creditsConsumed?: number;
    creditsReserved?: number;
  }>;
  artifacts?: {
    storyboardPersisted?: boolean;
    narrationStoragePath?: string | null;
    outputStoragePath?: string | null;
    thumbStoragePath?: string | null;
  };
  validation?: {
    checksPassed?: boolean;
    durationSec?: number;
  } | null;
  budget?: {
    standardCreditLimit?: number;
    campaignCreditLimit?: number;
  };
  expenditure?: {
    estimatedKieCredits?: number;
    reservedKieCredits?: number;
    actualKieCredits?: number;
    balanceBefore?: number | null;
    balanceAfter?: number | null;
    claudeUsd?: number;
  };
  lastError?: string | null;
  failedStage?: string | null;
  updatedAt?: string;
};

/**
 * Derive authoritative Kie.ai credit expenditure from persisted job metrics.
 * Never reports 0 confirmed credits when clip-level consumption is recorded, and
 * flags uncertain/submitted clips explicitly as pending reconciliation.
 */
export function buildVideoExpenditureSummary(
  metricsRaw: Record<string, unknown> | null | undefined,
  options?: {
    campaignCommittedCredits?: number | null;
    defaultPerVideoLimit?: number;
    defaultCampaignLimit?: number;
  }
): VideoExpenditureSummary | null {
  if (!metricsRaw || typeof metricsRaw !== "object") return null;
  const m = metricsRaw as RawCinematicMetrics;
  if (m.engine !== "cinematic-kie" && !m.expenditure && !Array.isArray(m.clips)) {
    return null;
  }

  const clips = Array.isArray(m.clips) ? m.clips : [];
  const totalClips = clips.length > 0 ? clips.length : 4;
  const completedClips = clips.filter((c) => c.status === "succeeded").length;

  const clipConsumedSum = Number(
    clips
      .reduce(
        (sum, c) =>
          sum + (typeof c.creditsConsumed === "number" ? c.creditsConsumed : 0),
        0
      )
      .toFixed(2)
  );
  const clipReservedSum = Number(
    clips
      .reduce(
        (sum, c) =>
          sum + (typeof c.creditsReserved === "number" ? c.creditsReserved : 0),
        0
      )
      .toFixed(2)
  );
  const uncertainClips = clips.filter(
    (c) =>
      c.status === "uncertain" ||
      (c.status === "submitted" && Boolean(c.taskId))
  );
  const uncertainCredits = Number(
    uncertainClips
      .reduce(
        (sum, c) =>
          sum +
          (typeof c.creditsReserved === "number" && c.creditsReserved > 0
            ? c.creditsReserved
            : 16),
        0
      )
      .toFixed(2)
  );

  const perVideoLimit =
    typeof m.budget?.standardCreditLimit === "number"
      ? m.budget.standardCreditLimit
      : options?.defaultPerVideoLimit ?? 64;
  const campaignLimit =
    typeof m.budget?.campaignCreditLimit === "number"
      ? m.budget.campaignCreditLimit
      : options?.defaultCampaignLimit ?? 128;

  const estimatedCredits =
    typeof m.expenditure?.estimatedKieCredits === "number"
      ? m.expenditure.estimatedKieCredits
      : perVideoLimit;

  const reportedActual =
    typeof m.expenditure?.actualKieCredits === "number"
      ? m.expenditure.actualKieCredits
      : 0;
  const confirmedCredits = Number(
    Math.max(reportedActual, clipConsumedSum).toFixed(2)
  );

  const reportedReserved =
    typeof m.expenditure?.reservedKieCredits === "number"
      ? m.expenditure.reservedKieCredits
      : 0;
  const reservedCredits = Number(
    Math.max(reportedReserved, clipReservedSum).toFixed(2)
  );

  const reconciliationPending = clips.some((c) => c.status === "uncertain");
  const remainingVideoCredits = Number(
    Math.max(0, perVideoLimit - confirmedCredits - reservedCredits).toFixed(2)
  );

  const campaignCommittedCredits =
    typeof options?.campaignCommittedCredits === "number"
      ? Number(options.campaignCommittedCredits.toFixed(2))
      : null;
  const remainingCampaignCredits =
    campaignCommittedCredits != null
      ? Number(Math.max(0, campaignLimit - campaignCommittedCredits).toFixed(2))
      : null;

  return {
    estimatedCredits,
    reservedCredits,
    confirmedCredits,
    uncertainCredits,
    reconciliationPending,
    completedClips,
    totalClips,
    perVideoLimit,
    remainingVideoCredits,
    campaignLimit,
    campaignCommittedCredits,
    remainingCampaignCredits,
    balanceBefore:
      typeof m.expenditure?.balanceBefore === "number"
        ? m.expenditure.balanceBefore
        : null,
    balanceAfter:
      typeof m.expenditure?.balanceAfter === "number"
        ? m.expenditure.balanceAfter
        : null,
    claudeUsd:
      typeof m.expenditure?.claudeUsd === "number"
        ? m.expenditure.claudeUsd
        : null,
  };
}

function mapCinematicStageToId(stage: string | undefined): ProductionStageId {
  switch (stage) {
    case "queued":
      return "queued";
    case "storyboard":
      return "cinematic_storyboard";
    case "reference_images":
      return "cinematic_reference_images";
    case "video_clips":
      return "cinematic_moving_footage";
    case "narration":
      return "cinematic_voiceover";
    case "assembly":
      return "cinematic_assembly";
    case "validation":
      return "cinematic_validation";
    case "uploading":
      return "cinematic_uploading";
    case "ready":
      return "ready_for_review";
    case "failed":
      return "failed";
    default:
      return "queued";
  }
}

/**
 * Derive monotonic 9-stage cinematic timeline from persisted job checkpoints.
 * Completed checkpoints NEVER move backwards, and a failed job identifies the
 * exact failed stage while preserving all previously completed stages.
 */
function buildCinematicStages(params: {
  metrics: RawCinematicMetrics;
  jobState: string | null;
  pipelineStage: string;
  hasVideo: boolean;
  isStalled: boolean;
  hasValidLease?: boolean;
}): {
  stages: ProductionStageView[];
  activeStageId: ProductionStageId;
  currentOperation: string;
} {
  const m = params.metrics;
  const clips = Array.isArray(m.clips) ? m.clips : [];
  const totalClips = clips.length > 0 ? clips.length : 4;
  const completedClips = clips.filter((c) => c.status === "succeeded").length;
  const allRefsDone =
    clips.length > 0 &&
    clips.every((c) => Boolean(c.refStoragePath || c.refImageUrl || c.status === "succeeded"));
  const allClipsDone = clips.length > 0 && completedClips >= totalClips;

  const isReady =
    params.jobState === "ready" ||
    m.stage === "ready" ||
    params.pipelineStage === "ready" ||
    params.hasVideo;
  const activeJobRunning =
    Boolean(params.hasValidLease) &&
    params.jobState !== "failed" &&
    m.stage !== "failed";
  const isFailed =
    !isReady &&
    !activeJobRunning &&
    (params.jobState === "failed" ||
      m.stage === "failed" ||
      params.pipelineStage === "failed");

  const stageFromMetrics = mapCinematicStageToId(m.stage);

  // Determine the highest reached stage index from durable checkpoints (monotonic).
  const hasStoryboard = Boolean(m.artifacts?.storyboardPersisted || clips.length > 0);
  const hasNarration = Boolean(m.artifacts?.narrationStoragePath);
  const hasValidationPassed = Boolean(m.validation?.checksPassed);
  const hasUploaded = Boolean(m.artifacts?.outputStoragePath);

  const stageOrder = CINEMATIC_VIDEO_STAGES;
  let inferredIndex = 0;
  if (isReady) {
    inferredIndex = stageOrder.indexOf("ready_for_review");
  } else {
    const failedMetricId =
      isFailed && m.failedStage ? mapCinematicStageToId(m.failedStage) : null;
    const metricIndex = stageOrder.indexOf(
      failedMetricId ?? stageFromMetrics
    );
    if (metricIndex >= 0) {
      inferredIndex = Math.max(inferredIndex, metricIndex);
    }
    if (hasUploaded) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_uploading"));
    } else if (hasValidationPassed) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_uploading"));
    } else if (hasNarration) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_assembly"));
    } else if (allClipsDone) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_voiceover"));
    } else if (allRefsDone || clips.some((c) => c.status === "submitted" || c.status === "succeeded" || c.status === "uncertain")) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_moving_footage"));
    } else if (hasStoryboard) {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_reference_images"));
    } else if (params.jobState === "rendering") {
      inferredIndex = Math.max(inferredIndex, stageOrder.indexOf("cinematic_storyboard"));
    }
  }

  const failedStageId: ProductionStageId | null = isFailed
    ? stageOrder[Math.min(Math.max(inferredIndex, 1), stageOrder.length - 2)]
    : null;
  const activeStageId: ProductionStageId = isReady
    ? "ready_for_review"
    : isFailed
      ? failedStageId ?? "failed"
      : params.isStalled
        ? "stalled"
        : stageOrder[inferredIndex];

  const stages: ProductionStageView[] = stageOrder.map((id, idx) => {
    const baseLabel =
      id === "cinematic_moving_footage"
        ? `Generating moving footage (${completedClips}/${totalClips} clips)`
        : STAGE_LABELS[id];

    if (isReady) {
      return {
        id,
        label: baseLabel,
        active: false,
        complete: true,
        status: "completed",
      };
    }

    if (isFailed) {
      const failedIdx = failedStageId ? stageOrder.indexOf(failedStageId) : inferredIndex;
      const status: ProductionStageStatus =
        idx < failedIdx
          ? "completed"
          : idx === failedIdx
            ? "failed"
            : "pending";
      return {
        id,
        label: baseLabel,
        active: idx === failedIdx,
        complete: status === "completed",
        status,
      };
    }

    if (idx < inferredIndex) {
      return {
        id,
        label: baseLabel,
        active: false,
        complete: true,
        status: "completed",
      };
    }

    if (idx === inferredIndex) {
      return {
        id,
        label: baseLabel,
        active: true,
        complete: false,
        status: params.isStalled ? "failed" : "processing",
      };
    }

    return {
      id,
      label: baseLabel,
      active: false,
      complete: false,
      status: "pending",
    };
  });

  const revisionSuffix =
    m.revisionMode === "captions_only"
      ? " (caption-only revision · 0 Kie credits)"
      : "";

  const currentStageLabel =
    stages[inferredIndex]?.label ?? STAGE_LABELS[stageOrder[inferredIndex]];

  const currentOperation = isReady
    ? "Ready for review"
    : isFailed
      ? `Failed during ${currentStageLabel}`
      : params.isStalled
        ? `Stalled at ${currentStageLabel} (worker lease expired)`
        : `${currentStageLabel}${revisionSuffix}`;

  return {
    stages,
    activeStageId,
    currentOperation,
  };
}

export function deriveActiveProductionStage(params: {
  contentType: string;
  pipelineStage: string;
  uxStatus: ContentUxStatus;
  hasCaption?: boolean;
  hasImage?: boolean;
  hasVideo?: boolean;
  hasBrandedVideo?: boolean;
  hasStoryboard?: boolean;
  gate1Approved?: boolean;
  demoAutomationPaused?: boolean;
  jobState?: string | null;
  stalled?: boolean;
}): ProductionStageId | null {
  const { pipelineStage, uxStatus } = params;
  const type = params.contentType.trim().toLowerCase();
  const job = normalizeJobState(params.jobState);

  if (uxStatus === "ready_for_review" || pipelineStage === "ready") {
    return "ready_for_review";
  }
  if (uxStatus === "needs_attention" || pipelineStage === "failed") {
    return "failed";
  }
  if (params.stalled) {
    return "stalled";
  }
  if (uxStatus === "waiting" && params.demoAutomationPaused) {
    return "paused_demo";
  }

  if (type === "video") {
    if (job === "uploading") return "uploading_media";
    if (job === "validating") return "validating_media";
    if (job === "rendering") return "rendering_video";
    if (job === "composing_scenes") return "composing_scenes";
    if (job === "pending") return "selecting_assets";
    if (job === "failed") return "failed";
    if (job === "ready") return "ready_for_review";

    if (uxStatus !== "changes_requested" && (params.hasVideo || params.hasBrandedVideo)) {
      return "ready_for_review";
    }

    if (pipelineStage === "copywriting") return "preparing_storyboard";
    if (params.hasCaption && !params.hasStoryboard) {
      return "preparing_storyboard";
    }
    if (params.hasStoryboard) {
      return "selecting_assets";
    }
    if (params.gate1Approved && !params.hasCaption) {
      return "queued";
    }
    if (pipelineStage === "producing" || pipelineStage === "visual") {
      return "preparing_storyboard";
    }
    if (pipelineStage === "ideation" && params.gate1Approved) {
      return "queued";
    }
    return "queued";
  }

  if (type === "carousel") {
    if (params.hasImage) return "ready_for_review";
    if (pipelineStage === "copywriting") return "preparing_slide_plan";
    if (pipelineStage === "producing" || pipelineStage === "visual") {
      return params.hasCaption
        ? "producing_carousel_slides"
        : "preparing_slide_plan";
    }
    if (params.gate1Approved && !params.hasCaption) return "queued";
    if (params.gate1Approved && params.hasCaption) {
      return "selecting_assets";
    }
    return "queued";
  }

  // Image / still
  if (params.hasImage) return "ready_for_review";
  if (pipelineStage === "copywriting") return "writing_caption";
  if (pipelineStage === "producing" || pipelineStage === "visual") {
    return params.hasCaption ? "composing_artwork" : "selecting_assets";
  }
  if (params.gate1Approved && !params.hasCaption) {
    return "queued";
  }
  if (
    pipelineStage === "ideation" ||
    uxStatus === "waiting" ||
    uxStatus === "ideas"
  ) {
    return params.gate1Approved ? "queued" : "preparing_brief";
  }
  return null;
}

export function buildProductionProgress(params: {
  contentType: string;
  pipelineStage: string;
  uxStatus: ContentUxStatus;
  hasCaption?: boolean;
  hasImage?: boolean;
  hasVideo?: boolean;
  hasBrandedVideo?: boolean;
  hasStoryboard?: boolean;
  gate1Approved?: boolean;
  demoAutomationPaused?: boolean;
  jobState?: string | null;
  stalled?: boolean;
}): ProductionStageView[] {
  const stages = productionStagesForFormat(params.contentType);
  const activeId = deriveActiveProductionStage(params);
  const mappedActive =
    activeId === "stalled"
      ? "queued"
      : activeId === "paused_demo"
        ? "queued"
        : activeId === "failed"
          ? null
          : activeId;
  const activeIndex = mappedActive ? stages.indexOf(mappedActive) : -1;

  return stages.map((id, index) => {
    const complete =
      activeId === "ready_for_review"
        ? true
        : activeIndex >= 0
          ? index < activeIndex
          : false;
    const active =
      id === mappedActive ||
      (activeId === "stalled" && id === "queued") ||
      (activeId === "paused_demo" && id === "queued");
    const status: ProductionStageStatus = complete
      ? "completed"
      : activeId === "failed" && index === 0
        ? "failed"
        : active
          ? activeId === "stalled"
            ? "failed"
            : "processing"
          : "pending";
    return {
      id,
      label: STAGE_LABELS[id],
      active,
      complete,
      status,
    };
  });
}

export function labelForProductionStage(id: ProductionStageId): string {
  return STAGE_LABELS[id];
}

export function isVideoProductionStalled(params: {
  contentType: string;
  gate1Status: string | null | undefined;
  pipelineStage: string;
  caption: string | null | undefined;
  gate1ReviewedAt?: string | null;
  updatedAt?: string | null;
  hasStoryboard?: boolean;
  hasVideo?: boolean;
  jobState?: string | null;
  job?: VideoRenderJobSnapshot | null;
  nowMs?: number;
  stallAfterMs?: number;
}): boolean {
  if (params.contentType.trim().toLowerCase() !== "video") return false;
  if (params.gate1Status !== "approved") return false;
  if (params.hasVideo) return false;

  const now = params.nowMs ?? Date.now();
  const stallAfter = params.stallAfterMs ?? 90_000;

  // When a render job exists, lease ownership is the single source of truth.
  if (params.job?.state || params.jobState) {
    const evalResult = evaluateVideoJobLease(
      params.job ?? { state: params.jobState },
      now,
      stallAfter
    );
    if (evalResult.hasValidLease || evalResult.isQueuedFresh) {
      return false;
    }
    if (evalResult.isAbandoned) {
      return true;
    }
    return false;
  }

  if (params.hasStoryboard) return false;
  if ((params.caption ?? "").trim()) return false;
  if (
    params.pipelineStage !== "ideation" &&
    params.pipelineStage !== "visual"
  ) {
    return false;
  }
  const anchor = params.gate1ReviewedAt || params.updatedAt;
  if (!anchor) return true;
  return now - Date.parse(anchor) >= stallAfter;
}

export function buildProductionProgressSnapshot(params: {
  contentType: string;
  pipelineStage: string;
  uxStatus: ContentUxStatus;
  caption?: string | null;
  imageUrl?: string | null;
  videoUrl?: string | null;
  brandedVideoUrl?: string | null;
  videoStoryboard?: unknown;
  gate1Status?: string | null;
  gate1ReviewedAt?: string | null;
  updatedAt?: string | null;
  errorMessage?: string | null;
  demoMode?: boolean;
  job?: VideoRenderJobSnapshot | null;
  engine?: string | null;
  metrics?: Record<string, unknown> | null;
  campaignLimit?: number;
  campaignCommittedCredits?: number | null;
  nowMs?: number;
}): ProductionProgressSnapshot {
  const now = params.nowMs ?? Date.now();
  const hasCaption = Boolean((params.caption ?? "").trim());
  const hasStoryboard = storyboardPresent(params.videoStoryboard);
  const gate1Approved = params.gate1Status === "approved";
  const hasVideo = Boolean(params.videoUrl || params.brandedVideoUrl);
  const leaseEval = evaluateVideoJobLease(params.job, now);
  const resolvedEngine =
    params.engine ??
    params.job?.engine ??
    (params.metrics && typeof params.metrics.engine === "string"
      ? params.metrics.engine
      : null);
  const expenditure = buildVideoExpenditureSummary(params.metrics, {
    campaignCommittedCredits: params.campaignCommittedCredits,
    defaultCampaignLimit: params.campaignLimit,
  });

  const stalled = isVideoProductionStalled({
    contentType: params.contentType,
    gate1Status: params.gate1Status,
    pipelineStage: params.pipelineStage,
    caption: params.caption,
    gate1ReviewedAt: params.gate1ReviewedAt,
    updatedAt: params.updatedAt,
    hasStoryboard,
    hasVideo,
    jobState: params.job?.state,
    job: params.job,
    nowMs: now,
  });

  const lastActivityAt = mostRecentIso([
    typeof params.metrics?.updatedAt === "string"
      ? params.metrics.updatedAt
      : null,
    params.job?.updatedAt,
    params.updatedAt,
    params.gate1ReviewedAt,
  ]);

  const anchor = params.job?.createdAt || params.gate1ReviewedAt || params.updatedAt;
  const completedEndIso =
    params.job?.state === "ready" || params.pipelineStage === "ready"
      ? params.job?.updatedAt || params.updatedAt
      : null;
  const elapsedMs = anchor
    ? Math.max(
        0,
        (completedEndIso ? Date.parse(completedEndIso) : now) -
          Date.parse(anchor)
      )
    : null;

  const isCinematicVideo =
    params.contentType.trim().toLowerCase() === "video" &&
    (resolvedEngine === "cinematic-kie" ||
      (params.metrics && params.metrics.engine === "cinematic-kie"));

  let stages: ProductionStageView[];
  let activeStageId: ProductionStageId | null;
  let currentOperation: string;
  let health: ProductionProgressSnapshot["health"] = "queued";

  if (isCinematicVideo) {
    const normalizedJobState = normalizeJobState(params.job?.state);
    const activeJobRunning =
      leaseEval.hasValidLease &&
      normalizedJobState !== "failed" &&
      (params.metrics as RawCinematicMetrics | null)?.stage !== "failed";
    const cinematic = buildCinematicStages({
      metrics: (params.metrics ?? {}) as RawCinematicMetrics,
      jobState: normalizedJobState,
      pipelineStage: params.pipelineStage,
      hasVideo,
      isStalled: stalled || leaseEval.isAbandoned,
      hasValidLease: leaseEval.hasValidLease,
    });
    stages = cinematic.stages;
    activeStageId = cinematic.activeStageId;
    currentOperation = cinematic.currentOperation;

    const hasFailedStage = stages.some((s) => s.status === "failed");
    if (activeStageId === "ready_for_review") {
      health = "complete";
    } else if (activeJobRunning) {
      health = "active";
    } else if (
      activeStageId === "failed" ||
      hasFailedStage ||
      normalizedJobState === "failed" ||
      params.pipelineStage === "failed"
    ) {
      health = "failed";
    } else if (stalled || leaseEval.isAbandoned) {
      health = "stalled";
    } else if (leaseEval.hasValidLease) {
      health = "active";
    } else if (activeStageId === "queued" || leaseEval.isQueuedFresh) {
      health = "queued";
    } else {
      // Never describe a job as actively processing without an active lease.
      health = "stalled";
    }
  } else {
    activeStageId = deriveActiveProductionStage({
      contentType: params.contentType,
      pipelineStage: params.pipelineStage,
      uxStatus: params.uxStatus,
      hasCaption,
      hasImage: Boolean(params.imageUrl),
      hasVideo: Boolean(params.videoUrl),
      hasBrandedVideo: Boolean(params.brandedVideoUrl),
      hasStoryboard,
      gate1Approved,
      demoAutomationPaused: Boolean(params.demoMode && params.uxStatus === "waiting"),
      jobState: params.job?.state,
      stalled,
    });

    stages = buildProductionProgress({
      contentType: params.contentType,
      pipelineStage: params.pipelineStage,
      uxStatus: params.uxStatus,
      hasCaption,
      hasImage: Boolean(params.imageUrl),
      hasVideo: Boolean(params.videoUrl),
      hasBrandedVideo: Boolean(params.brandedVideoUrl),
      hasStoryboard,
      gate1Approved,
      demoAutomationPaused: Boolean(params.demoMode && params.uxStatus === "waiting"),
      jobState: params.job?.state,
      stalled,
    });

    if (activeStageId === "ready_for_review") health = "complete";
    else if (activeStageId === "failed") health = "failed";
    else if (activeStageId === "stalled") health = "stalled";
    else if (activeStageId === "paused_demo") health = "paused";
    else if (
      params.job?.state &&
      !leaseEval.hasValidLease &&
      leaseEval.isAbandoned
    ) {
      health = "stalled";
    } else if (
      activeStageId === "rendering_video" ||
      activeStageId === "composing_scenes" ||
      activeStageId === "validating_media" ||
      activeStageId === "uploading_media" ||
      activeStageId === "writing_caption" ||
      activeStageId === "preparing_brief" ||
      activeStageId === "generating_background" ||
      activeStageId === "composing_artwork" ||
      activeStageId === "generating_artwork" ||
      activeStageId === "preparing_slide_plan" ||
      activeStageId === "producing_carousel_slides" ||
      activeStageId === "validating_carousel" ||
      activeStageId === "preparing_storyboard" ||
      activeStageId === "selecting_assets"
    ) {
      health = "active";
    }

    currentOperation =
      activeStageId === "stalled"
        ? "Approved, but caption/storyboard/render never started"
        : activeStageId
          ? STAGE_LABELS[activeStageId]
          : "Unknown";
  }

  let recoveryHint: string | null = null;
  if (health === "stalled") {
    recoveryHint = leaseEval.leaseExpired
      ? "The video render lease expired before completion. Use Resume production to continue from the last persisted checkpoint — completed storyboard, reference images, and clips will be reused."
      : "Production is stalled after Gate 1 approval — no caption, storyboard, or active render job exists. Re-trigger the existing advanceRun path using Resume production.";
  } else if (health === "failed") {
    recoveryHint =
      params.job?.errorMessage ||
      params.errorMessage ||
      "Production failed. Review the failed stage and use Retry production when ready.";
  }

  const technicalParts = [
    `pipeline=${params.pipelineStage}`,
    `gate1=${params.gate1Status ?? "unknown"}`,
    hasCaption ? "caption=yes" : "caption=no",
    hasStoryboard || isCinematicVideo ? "storyboard=yes" : "storyboard=no",
    params.job?.id ? `job_id=${String(params.job.id).slice(0, 8)}` : null,
    params.job?.state ? `job=${params.job.state}` : "job=none",
    resolvedEngine ? `engine=${resolvedEngine}` : null,
    params.job?.leaseToken
      ? `lease=${String(params.job.leaseToken).slice(0, 8)}… (${leaseEval.hasValidLease ? "valid" : "expired"})`
      : null,
    params.job?.leaseExpiresAt
      ? `lease_expires=${params.job.leaseExpiresAt}`
      : null,
    params.job?.errorMessage || params.errorMessage
      ? `error=${params.job?.errorMessage ?? params.errorMessage}`
      : null,
  ].filter(Boolean);

  return {
    stages,
    activeStageId,
    currentOperation,
    health,
    startedAt: anchor ?? null,
    elapsedMs,
    lastActivityAt,
    recoveryHint,
    technicalDetail: technicalParts.join(" · "),
    hasActiveLease: leaseEval.hasValidLease,
    leaseExpired: leaseEval.leaseExpired,
    expenditure,
  };
}
