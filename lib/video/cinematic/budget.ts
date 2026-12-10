import {
  CLAUDE_MAX_STORYBOARD_USD,
  DEFAULT_CAMPAIGN_CREDIT_LIMIT,
  KIE_ABSOLUTE_MAX_CREDITS,
  KIE_CLIP_DURATION_SEC,
  KIE_CLIP_RESOLUTION,
  KIE_DEFAULT_MODEL,
  KIE_MAX_INITIAL_CLIPS,
  KIE_PUBLISHED_CREDITS_PER_CLIP,
  KIE_STANDARD_BUDGET_CREDITS,
  type CinematicJobMetrics,
  type CinematicRevisionMode,
} from "@/lib/video/cinematic/types";

export type PricingCheckInput = {
  model: string;
  resolution: string;
  durationSec: number;
  expectedCreditsPerClip: number;
  liveBalanceCredits: number;
  metrics: CinematicJobMetrics;
  campaignCreditsCommitted: number;
  isRetry?: boolean;
};

export type PricingCheckResult =
  | {
      allowed: true;
      creditsToReserve: number;
      effectiveJobLimit: number;
      remainingJobCreditsAfter: number;
      remainingCampaignCreditsAfter: number;
    }
  | {
      allowed: false;
      code:
        | "unsupported_model"
        | "unsupported_spec"
        | "pricing_mismatch"
        | "insufficient_account_balance"
        | "job_budget_exceeded"
        | "retry_not_authorized"
        | "campaign_budget_exceeded"
        | "max_clips_exceeded"
        | "uncertain_submission_pending";
      reason: string;
    };

/**
 * Resolve configured campaign-level credit cap (env override allowed within safe bounds).
 */
export function resolveCampaignCreditLimit(): number {
  const raw = Number(process.env.KIE_CAMPAIGN_CREDIT_LIMIT ?? "");
  if (Number.isFinite(raw) && raw >= KIE_STANDARD_BUDGET_CREDITS) {
    return Math.min(Math.floor(raw), 1000);
  }
  return DEFAULT_CAMPAIGN_CREDIT_LIMIT;
}

/**
 * Validate model, pricing, live account balance, job cap (64 standard / 80 absolute
 * with explicit retry authorization), and campaign-level cap BEFORE every chargeable
 * Kie.ai submission.
 */
export function validateKieClipSubmission(
  input: PricingCheckInput
): PricingCheckResult {
  if (input.model !== KIE_DEFAULT_MODEL) {
    return {
      allowed: false,
      code: "unsupported_model",
      reason: `Refusing non-default Kie.ai model "${input.model}". Only "${KIE_DEFAULT_MODEL}" is authorized.`,
    };
  }

  if (
    input.resolution !== KIE_CLIP_RESOLUTION ||
    input.durationSec !== KIE_CLIP_DURATION_SEC
  ) {
    return {
      allowed: false,
      code: "unsupported_spec",
      reason: `Refusing clip spec ${input.resolution}/${input.durationSec}s. Only ${KIE_CLIP_RESOLUTION}/${KIE_CLIP_DURATION_SEC}s clips are authorized.`,
    };
  }

  if (input.expectedCreditsPerClip !== KIE_PUBLISHED_CREDITS_PER_CLIP) {
    return {
      allowed: false,
      code: "pricing_mismatch",
      reason: `Unexpected Kie.ai clip price ${input.expectedCreditsPerClip} credits (expected ${KIE_PUBLISHED_CREDITS_PER_CLIP}). Halting before submission.`,
    };
  }

  const uncertain = input.metrics.clips.find(
    (c) => c.status === "submitted" || c.status === "uncertain"
  );
  if (uncertain) {
    return {
      allowed: false,
      code: "uncertain_submission_pending",
      reason: `Scene ${uncertain.sceneNumber} has an unreconciled submission (taskId=${uncertain.taskId ?? "unknown"}). Reconcile provider state before submitting another clip.`,
    };
  }

  const succeededClips = input.metrics.clips.filter(
    (c) => c.status === "succeeded"
  ).length;
  if (!input.isRetry && succeededClips >= KIE_MAX_INITIAL_CLIPS) {
    return {
      allowed: false,
      code: "max_clips_exceeded",
      reason: `Maximum ${KIE_MAX_INITIAL_CLIPS} initial clips already succeeded for this video.`,
    };
  }

  const creditsToReserve = KIE_PUBLISHED_CREDITS_PER_CLIP;
  if (input.liveBalanceCredits < creditsToReserve) {
    return {
      allowed: false,
      code: "insufficient_account_balance",
      reason: `Live Kie.ai balance (${input.liveBalanceCredits} credits) is below required ${creditsToReserve} credits. Automatic top-up is disabled.`,
    };
  }

  const currentJobCommitted =
    input.metrics.expenditure.actualKieCredits +
    input.metrics.expenditure.reservedKieCredits;
  const projectedJobCredits = currentJobCommitted + creditsToReserve;

  const effectiveJobLimit = input.metrics.budget.retryAuthorized
    ? Math.min(input.metrics.budget.absoluteCreditLimit, KIE_ABSOLUTE_MAX_CREDITS)
    : Math.min(input.metrics.budget.standardCreditLimit, KIE_STANDARD_BUDGET_CREDITS);

  if (projectedJobCredits > KIE_ABSOLUTE_MAX_CREDITS) {
    return {
      allowed: false,
      code: "job_budget_exceeded",
      reason: `Projected video spend (${projectedJobCredits} credits) exceeds absolute maximum of ${KIE_ABSOLUTE_MAX_CREDITS} credits.`,
    };
  }

  if (
    projectedJobCredits > KIE_STANDARD_BUDGET_CREDITS &&
    !input.metrics.budget.retryAuthorized
  ) {
    return {
      allowed: false,
      code: "retry_not_authorized",
      reason: `Projected video spend (${projectedJobCredits} credits) exceeds standard ${KIE_STANDARD_BUDGET_CREDITS}-credit limit. Explicit retry authorization is required for the 16-credit reserve (max ${KIE_ABSOLUTE_MAX_CREDITS}).`,
    };
  }

  if (projectedJobCredits > effectiveJobLimit) {
    return {
      allowed: false,
      code: "job_budget_exceeded",
      reason: `Projected video spend (${projectedJobCredits} credits) exceeds configured job limit (${effectiveJobLimit} credits).`,
    };
  }

  const campaignLimit = input.metrics.budget.campaignCreditLimit;
  const projectedCampaignCredits =
    input.campaignCreditsCommitted + creditsToReserve;
  if (projectedCampaignCredits > campaignLimit) {
    return {
      allowed: false,
      code: "campaign_budget_exceeded",
      reason: `Projected campaign spend (${projectedCampaignCredits} credits) exceeds campaign-level limit (${campaignLimit} credits).`,
    };
  }

  return {
    allowed: true,
    creditsToReserve,
    effectiveJobLimit,
    remainingJobCreditsAfter: effectiveJobLimit - projectedJobCredits,
    remainingCampaignCreditsAfter: campaignLimit - projectedCampaignCredits,
  };
}

/**
 * Enforce the $0.25 Claude per-video storyboard budget ceiling.
 */
export function assertClaudeBudget(
  existingUsd: number,
  nextCallUsd: number,
  maxUsd: number = CLAUDE_MAX_STORYBOARD_USD
): void {
  const projected = Number((existingUsd + nextCallUsd).toFixed(5));
  if (projected > maxUsd) {
    throw new Error(
      `Claude storyboard spend ($${projected.toFixed(4)}) exceeds per-video limit ($${maxUsd.toFixed(2)}).`
    );
  }
}

/**
 * Estimate Claude Sonnet 4.6 USD spend from token counts ($3/M input, $15/M output).
 */
export function estimateClaudeUsd(
  inputTokens: number,
  outputTokens: number
): number {
  return Number(
    ((inputTokens / 1_000_000) * 3.0 + (outputTokens / 1_000_000) * 15.0).toFixed(
      5
    )
  );
}

/**
 * Classify a Gate 2 revision request (`edit_feedback`) so caption, voiceover,
 * music, and product/CTA changes REUSE existing Seedance footage at 0 credits.
 * New footage generation is ONLY chosen when explicitly requested AND authorized.
 */
export function classifyVideoRevisionScope(
  editFeedback: string | null | undefined,
  options?: { hasExistingClips?: boolean; retryAuthorized?: boolean }
): {
  mode: CinematicRevisionMode;
  reusesExistingFootage: boolean;
  requiresNewKieCredits: boolean;
  reason: string;
} {
  if (!options?.hasExistingClips) {
    return {
      mode: "full",
      reusesExistingFootage: false,
      requiresNewKieCredits: true,
      reason: "No persisted video clips available; full production required.",
    };
  }

  const text = (editFeedback ?? "").trim().toLowerCase();
  if (!text) {
    return {
      mode: "captions_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason: "Default targeted refresh reuses existing footage at zero Kie.ai credits.",
    };
  }

  const wantsNewFootage =
    /\b(regenerate\s+(scene|clip|footage|video)|new\s+(footage|clip|scene)|replace\s+(scene|clip|footage)|redo\s+(scene|clip|footage)|retry\s+clip)\b/i.test(
      text
    );
  if (wantsNewFootage) {
    if (options?.retryAuthorized) {
      return {
        mode: "footage_retry",
        reusesExistingFootage: false,
        requiresNewKieCredits: true,
        reason:
          "Explicit footage retry requested and authorized within the 80-credit absolute cap.",
      };
    }
    return {
      mode: "product_cta_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason:
        "Footage regeneration requires explicit retry authorization; preserving existing clips without spending credits.",
    };
  }

  const mentionsCaption =
    /\b(captions?|subtitles?|text\s+size|font\s+size|lower\s+third|safe\s+zone|text\s+position|placement)\b/i.test(
      text
    );
  const mentionsVoice =
    /\b(voice|voiceover|narration|narrator|pronunciation|pace|pacing|accent|speak|script|audio\s+line)\b/i.test(
      text
    );
  const mentionsMusic =
    /\b(music|track|soundtrack|sfx|sound\s+effect|volume|ducking|loudness|mix)\b/i.test(
      text
    );
  const mentionsProductCta =
    /\b(product|cta|call\s+to\s+action|logo|brand|closing|outro|spec|badge|layout|headline|price|offer|sku)\b/i.test(
      text
    );

  if (mentionsVoice) {
    return {
      mode: "voiceover_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason:
        "Voiceover/narration revision re-synthesizes local Kokoro narration and captions while reusing all existing footage (0 Kie.ai credits).",
    };
  }
  if (mentionsMusic) {
    return {
      mode: "music_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason:
        "Music/SFX revision remixes audio while reusing all existing footage and narration (0 Kie.ai credits).",
    };
  }
  if (mentionsProductCta) {
    return {
      mode: "product_cta_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason:
        "Product/CTA layout revision re-renders Scene 5/6 overlays while reusing all existing footage (0 Kie.ai credits).",
    };
  }
  if (mentionsCaption) {
    return {
      mode: "captions_only",
      reusesExistingFootage: true,
      requiresNewKieCredits: false,
      reason:
        "Caption revision re-renders caption overlays while reusing all existing footage, narration, and music (0 Kie.ai credits).",
    };
  }

  // Safe default: never spend Kie.ai credits unless explicitly authorized
  return {
    mode: "product_cta_only",
    reusesExistingFootage: true,
    requiresNewKieCredits: false,
    reason:
      "Revision scoped to overlays/narration/audio while preserving existing moving footage (0 Kie.ai credits).",
  };
}

/**
 * Sum committed Kie.ai credits (actual + reserved) across all jobs in a campaign run.
 */
export function sumCampaignCommittedCredits(
  jobsMetrics: Array<Partial<CinematicJobMetrics> | null | undefined>
): number {
  let total = 0;
  for (const m of jobsMetrics) {
    if (!m || m.engine !== "cinematic-kie") continue;
    const actual = Number(m.expenditure?.actualKieCredits ?? 0);
    const reserved = Number(m.expenditure?.reservedKieCredits ?? 0);
    if (Number.isFinite(actual)) total += actual;
    if (Number.isFinite(reserved)) total += reserved;
  }
  return Number(total.toFixed(2));
}
