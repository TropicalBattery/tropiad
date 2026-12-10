import { createAdminClient } from "@/lib/supabase/admin";
import {
  detectOrphanedRunningStep,
  RUN_LOCK_STALE_MS,
  type OrphanReason,
} from "@/lib/agents/run-steps";
import { withSupabaseTransientRetry } from "@/lib/supabase/resilience";
import type { RunStep } from "@/lib/supabase/types";

export type CampaignStageKey =
  | "research"
  | "ideation"
  | "validation"
  | "ideas_ready";

export type CampaignStageStatus =
  | "pending"
  | "active"
  | "completed"
  | "failed"
  | "skipped";

export type CampaignStageView = {
  key: CampaignStageKey;
  label: string;
  status: CampaignStageStatus;
  description: string;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
};

export type CampaignAttemptHistoryItem = {
  id: string;
  stage: string;
  attempt: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  userMessage: string | null;
  technicalDetail: string | null;
};

export type CampaignFormatBreakdown = {
  image: number;
  carousel: number;
  video: number;
  total: number;
};

export type CampaignItemCounts = {
  pendingApproval: number;
  processing: number;
  completed: number;
  held: number;
  failed: number;
};

export type CampaignHealth =
  | "healthy"
  | "awaiting_provider"
  | "stalled"
  | "failed"
  | "complete";

export type CampaignProgressView = {
  runId: string;
  weekStart: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  lockedBy: string | null;
  ideaCount: number;
  /** Total concepts generated in this run across all stages (never drops to 0 after Gate 1 approval). */
  totalConceptCount: number;
  formatBreakdown: CampaignFormatBreakdown;
  itemCounts: CampaignItemCounts;
  stages: CampaignStageView[];
  attemptHistory: CampaignAttemptHistoryItem[];
  /** True when the client should call /process to advance one bounded stage. */
  needsProcessing: boolean;
  /** True when generation phase is finished (success or terminal failure). */
  terminal: boolean;
  /**
   * Failed or stalled after successful trend research — UI may offer an explicit
   * ideation retry (claude_retry budget) without repeating trend research.
   */
  canAuthorizeIdeationRetry: boolean;
  /**
   * Failed or stalled during trend research before research completed — UI may
   * offer an explicit operator-authorized research retry on the same run.
   */
  canAuthorizeResearchRetry: boolean;
  /** Set when a running generation step lost worker ownership / timed out. */
  orphanedStage: "trend_research" | "ideation" | null;
  orphanReason: OrphanReason | null;
  /** Campaign generation vs creative production. */
  phase: "campaign_ideation" | "creative_production" | "complete" | "failed";
  /** Concise label of the current active operation. */
  currentOperation: string;
  /** Actual start time of campaign generation (never mutated by later approvals/revisions). */
  generationStartedAt: string | null;
  /** Actual completion time of campaign generation (strictly from ideation/trend step completion, never run.updated_at). */
  generationCompletedAt: string | null;
  /** Actual start time of the currently running operation (generation step or active creative production step). */
  activeOperationStartedAt: string | null;
  /** Active processing time excluding human approval idle delays. */
  activeProcessingElapsedMs: number;
  message: string;
  userMessage: string;
  technicalDetail: string | null;
  health: CampaignHealth;
  /** Total active processing duration for this campaign's generation/production steps. */
  totalElapsedMs: number;
  /** Time for the current attempt of the active stage (resets on retry). */
  attemptElapsedMs: number;
  lastActivityAt: string;
  /** @deprecated use activeProcessingElapsedMs */
  elapsedMs: number;
};

const STAGE_LABELS: Record<CampaignStageKey, string> = {
  research: "Research",
  ideation: "Ideation",
  validation: "Validation",
  ideas_ready: "Ideas ready",
};

const STALL_MS = 3 * 60 * 1000;

function latestStep(steps: RunStep[], stepName: string): RunStep | null {
  const matches = steps.filter((step) => step.step_name === stepName);
  if (matches.length === 0) return null;
  return matches.sort((a, b) =>
    (b.started_at ?? b.created_at).localeCompare(a.started_at ?? a.created_at)
  )[0];
}

export function userFacingCampaignError(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return "Campaign generation failed.";
  const lower = text.toLowerCase();
  if (lower.includes("parse structured json") || lower.includes("not valid json")) {
    return "Concept generation returned an unreadable response. You can retry ideation without repeating research.";
  }
  if (lower.includes("truncated") || lower.includes("incomplete marketing")) {
    return "Concept generation was cut off before finishing. Retry ideation to continue.";
  }
  if (lower.includes("budget") || lower.includes("ceiling")) {
    return "The campaign spending limit would be exceeded. Review budget before retrying.";
  }
  if (lower.includes("timeout") || lower.includes("timed out")) {
    return "The request took too long. Progress was saved — you can resume safely.";
  }
  if (lower.includes("unauthorized") || lower.includes("401")) {
    return "The AI provider rejected the request. Check credentials and try again.";
  }
  if (text.length > 160 || text.includes("{") || text.includes("TypeError")) {
    return "Campaign generation hit a technical error. Expand details if you need the raw message.";
  }
  return text;
}

function mapStepStatus(
  step: RunStep | null,
  opts: { forcePending?: boolean; forceActive?: boolean }
): CampaignStageStatus {
  if (opts.forcePending) return "pending";
  if (opts.forceActive) return "active";
  if (!step) return "pending";
  if (step.status === "succeeded") return "completed";
  if (step.status === "running") return "active";
  if (step.status === "failed") return "failed";
  return "pending";
}

export function buildCampaignProgressView(params: {
  run: {
    id: string;
    week_start: string;
    status: string;
    created_at: string;
    updated_at: string;
    locked_at: string | null;
    locked_by: string | null;
  };
  steps: RunStep[];
  ideaCount: number;
  totalConceptCount?: number;
  formatBreakdown?: CampaignFormatBreakdown;
  itemCounts?: CampaignItemCounts;
  nowMs?: number;
  /** Client-side optimistic: retry accepted, awaiting backend confirmation. */
  clientResuming?: boolean;
}): CampaignProgressView {
  const nowMs = params.nowMs ?? Date.now();
  const trendStep = latestStep(params.steps, "trend_research");
  const ideationStep = latestStep(params.steps, "ideation");
  const runFailed = params.run.status === "failed";
  const ideasDone =
    params.run.status === "gate1_pending" ||
    params.run.status === "gate2_pending" ||
    params.run.status === "publishing" ||
    params.run.status === "complete";

  const trendOrphan =
    !params.clientResuming && !ideasDone
      ? detectOrphanedRunningStep({ run: params.run, step: trendStep, nowMs })
      : { orphaned: false as const, reason: null };
  const ideationOrphan =
    !params.clientResuming && !ideasDone
      ? detectOrphanedRunningStep({ run: params.run, step: ideationStep, nowMs })
      : { orphaned: false as const, reason: null };
  const hasOrphanedGenerationStep =
    trendOrphan.orphaned || ideationOrphan.orphaned;
  const orphanedStage: "trend_research" | "ideation" | null =
    ideationOrphan.orphaned
      ? "ideation"
      : trendOrphan.orphaned
        ? "trend_research"
        : null;
  const orphanReason: OrphanReason | null = ideationOrphan.orphaned
    ? ideationOrphan.reason
    : trendOrphan.orphaned
      ? trendOrphan.reason
      : null;

  // On failure or orphaned stall after research: later stages stay pending (not failed) except ideation.
  const researchStatus: CampaignStageStatus = trendOrphan.orphaned
    ? "failed"
    : mapStepStatus(trendStep, {});
  const ideationFailed =
    (ideationStep?.status === "failed" && runFailed) || ideationOrphan.orphaned;
  const ideationStatus: CampaignStageStatus = params.clientResuming
    ? "active"
    : ideationOrphan.orphaned
      ? "failed"
      : mapStepStatus(ideationStep, {
          forcePending:
            researchStatus !== "completed" && researchStatus !== "active",
        });

  const validationStatus: CampaignStageStatus = ideasDone
    ? "completed"
    : params.clientResuming || ideationStatus === "active"
      ? "pending"
      : ideationFailed
        ? "pending"
        : ideationStatus === "completed"
          ? "active"
          : "pending";

  const ideasReadyStatus: CampaignStageStatus = ideasDone
    ? "completed"
    : ideationFailed
      ? "pending"
      : "pending";

  const stages: CampaignStageView[] = [
    {
      key: "research",
      label: STAGE_LABELS.research,
      status: researchStatus,
      description:
        researchStatus === "completed"
          ? "Trend research complete"
          : trendOrphan.orphaned
            ? "Trend research interrupted (no active worker)"
            : researchStatus === "active"
              ? "Researching market angles"
              : "Waiting to research trends",
      errorMessage:
        researchStatus === "failed"
          ? trendStep?.error_message ??
            (trendOrphan.orphaned
              ? "Trend research lost active worker ownership."
              : null)
          : null,
      startedAt: trendStep?.started_at ?? null,
      completedAt: trendStep?.completed_at ?? null,
    },
    {
      key: "ideation",
      label: STAGE_LABELS.ideation,
      status:
        ideationStatus === "failed" && !runFailed && !ideationOrphan.orphaned
          ? "pending"
          : ideationStatus,
      description: params.clientResuming
        ? "Resuming concept ideation"
        : ideationOrphan.orphaned
          ? "Ideation interrupted — ready to resume"
          : ideationStatus === "active"
            ? "Awaiting AI concept response"
            : ideationStatus === "completed"
              ? "Concepts generated"
              : ideationFailed
                ? "Ideation needs a retry"
                : "Waiting for ideation",
      errorMessage: ideationFailed
        ? ideationStep?.error_message ??
          (ideationOrphan.orphaned
            ? "Ideation lost active worker ownership before completing."
            : null)
        : null,
      startedAt: ideationStep?.started_at ?? null,
      completedAt: ideationStep?.completed_at ?? null,
    },
    {
      key: "validation",
      label: STAGE_LABELS.validation,
      status: validationStatus,
      description:
        validationStatus === "completed"
          ? "Concepts validated and stored"
          : validationStatus === "active"
            ? "Validating concept structure"
            : "Validates after ideation finishes",
      errorMessage: null,
      startedAt: null,
      completedAt: ideasDone ? params.run.updated_at : null,
    },
    {
      key: "ideas_ready",
      label: STAGE_LABELS.ideas_ready,
      status: ideasReadyStatus,
      description: ideasDone
        ? `${params.ideaCount} idea${params.ideaCount === 1 ? "" : "s"} ready for review`
        : "Ideas appear here when the campaign finishes",
      errorMessage: null,
      startedAt: null,
      completedAt: ideasDone ? params.run.updated_at : null,
    },
  ];

  // If ideation is completed but run not yet gate1, treat validation as active briefly.
  if (
    !ideasDone &&
    !runFailed &&
    !hasOrphanedGenerationStep &&
    !params.clientResuming &&
    ideationStep?.status === "succeeded"
  ) {
    stages[2].status = "active";
    stages[2].description = "Finalizing campaign ideas";
  }

  // Stop automatic polling when generation finished, failed, or stalled with an
  // orphaned step (never auto-invoke duplicate Claude requests).
  const terminal = runFailed || ideasDone || hasOrphanedGenerationStep;
  const lockedAtMs = params.run.locked_at
    ? Date.parse(params.run.locked_at)
    : Number.NaN;
  const hasFreshLock =
    Boolean(params.run.locked_at) &&
    !Number.isNaN(lockedAtMs) &&
    nowMs - lockedAtMs < RUN_LOCK_STALE_MS;

  // Only signal needsProcessing when no backend worker holds a fresh lock and no
  // generation step is already actively running (prevents repeated POST /process).
  const needsProcessing =
    !terminal &&
    !params.clientResuming &&
    params.run.status === "pending" &&
    !hasFreshLock &&
    trendStep?.status !== "running" &&
    ideationStep?.status !== "running" &&
    (researchStatus !== "completed" || ideationStep?.status !== "succeeded");

  const canAuthorizeIdeationRetry =
    researchStatus === "completed" &&
    ((runFailed && Boolean(ideationStep && ideationStep.status === "failed")) ||
      ideationOrphan.orphaned);

  const canAuthorizeResearchRetry =
    researchStatus !== "completed" &&
    ((runFailed && (!trendStep || trendStep.status === "failed")) ||
      trendOrphan.orphaned);

  const technicalDetail =
    (ideationFailed ? ideationStep?.error_message : null) ||
    (researchStatus === "failed" ? trendStep?.error_message : null) ||
    (ideationOrphan.orphaned
      ? `Orphaned ideation step (${ideationOrphan.reason}): no active backend processor.`
      : null) ||
    (trendOrphan.orphaned
      ? `Orphaned trend_research step (${trendOrphan.reason}): no active backend processor.`
      : null);

  const userMessage = params.clientResuming
    ? "Retry accepted. Waiting for the server to confirm ideation…"
    : ideasDone
      ? params.ideaCount > 0
        ? `Campaign complete — ${params.ideaCount} idea${params.ideaCount === 1 ? "" : "s"} ready for review.`
        : "Campaign generation finished."
      : ideationOrphan.orphaned
        ? "Campaign processing stalled before ideation finished (no active backend worker). Completed trend research is preserved — use Resume ideation to retry without repeating research."
        : trendOrphan.orphaned
          ? "Campaign processing stalled during trend research (no active backend worker). Review status before retrying."
          : runFailed
            ? userFacingCampaignError(technicalDetail)
            : ideationStatus === "active"
              ? "Awaiting the AI response for concept ideation. This can take a couple of minutes."
              : researchStatus === "active"
                ? "Researching trends for this campaign…"
                : params.run.locked_at
                  ? "Campaign processing is in progress…"
                  : "Campaign is queued.";

  const activeStage = stages.find((s) => s.status === "active");
  const runningProductionStep =
    [...params.steps]
      .filter(
        (s) =>
          s.status === "running" &&
          s.step_name !== "trend_research" &&
          s.step_name !== "ideation" &&
          s.step_name !== "gate1_review" &&
          s.step_name !== "gate2_review"
      )
      .sort((a, b) =>
        (b.started_at ?? b.created_at).localeCompare(a.started_at ?? a.created_at)
      )[0] ?? null;

  const itemCounts: CampaignItemCounts = params.itemCounts ?? {
    pendingApproval: params.ideaCount,
    processing: runningProductionStep ? 1 : 0,
    completed: 0,
    held: 0,
    failed: 0,
  };
  const totalConceptCount = params.totalConceptCount ?? params.ideaCount;

  const productionActive =
    ideasDone && (itemCounts.processing > 0 || Boolean(runningProductionStep));

  const activeOperationStartedAt = productionActive
    ? runningProductionStep?.started_at ?? params.run.locked_at ?? params.run.updated_at
    : activeStage?.startedAt ??
      (params.clientResuming ? params.run.updated_at : null) ??
      (terminal ? null : params.run.created_at);

  const attemptStartedAt =
    activeOperationStartedAt ?? params.run.created_at;
  const attemptElapsedMs = Math.max(
    0,
    nowMs - new Date(attemptStartedAt).getTime()
  );

  // Sum actual active processing time strictly from machine-executed steps
  // (excluding human Gate 1 / Gate 2 approval wait intervals).
  const machineSteps = params.steps.filter(
    (s) => s.step_name !== "gate1_review" && s.step_name !== "gate2_review"
  );
  let activeProcessingElapsedMs = 0;
  for (const s of machineSteps) {
    const startMs = Date.parse(s.started_at ?? s.created_at);
    if (Number.isNaN(startMs)) continue;
    if (s.completed_at) {
      const endMs = Date.parse(s.completed_at);
      if (!Number.isNaN(endMs) && endMs >= startMs) {
        activeProcessingElapsedMs += endMs - startMs;
      }
    } else if (s.status === "running") {
      const isOrphanedThisStep =
        (s.id === ideationStep?.id && ideationOrphan.orphaned) ||
        (s.id === trendStep?.id && trendOrphan.orphaned);
      if (isOrphanedThisStep) {
        // Freeze elapsed timer at last recorded run update instead of counting forever.
        const stopMs = Math.max(startMs, Date.parse(params.run.updated_at) || startMs);
        activeProcessingElapsedMs += Math.max(0, stopMs - startMs);
      } else {
        activeProcessingElapsedMs += Math.max(0, nowMs - startMs);
      }
    }
  }
  if (activeProcessingElapsedMs === 0 && !terminal) {
    activeProcessingElapsedMs = attemptElapsedMs;
  }

  const generationStartedAt =
    trendStep?.started_at ?? ideationStep?.started_at ?? params.run.created_at;
  const generationCompletedAt = ideasDone
    ? ideationStep?.completed_at ?? trendStep?.completed_at ?? params.run.created_at
    : null;

  let health: CampaignHealth = "healthy";
  if (hasOrphanedGenerationStep) health = "stalled";
  else if (runFailed) health = "failed";
  else if (productionActive) {
    health =
      attemptElapsedMs > STALL_MS * 2 && !params.run.locked_at
        ? "stalled"
        : "awaiting_provider";
  } else if (ideasDone) health = "complete";
  else if (params.clientResuming || ideationStatus === "active" || researchStatus === "active") {
    health =
      attemptElapsedMs > STALL_MS && !params.run.locked_at
        ? "stalled"
        : "awaiting_provider";
  } else if (params.run.locked_at) {
    health = "awaiting_provider";
  }

  const attemptHistory: CampaignAttemptHistoryItem[] = [...params.steps]
    .sort((a, b) =>
      (a.started_at ?? a.created_at).localeCompare(b.started_at ?? b.created_at)
    )
    .map((step) => ({
      id: step.id,
      stage: step.step_name,
      attempt: step.attempt_count ?? 1,
      status: step.status,
      startedAt: step.started_at,
      completedAt: step.completed_at,
      userMessage:
        step.status === "failed"
          ? userFacingCampaignError(step.error_message)
          : step.status === "succeeded"
            ? `${step.step_name.replaceAll("_", " ")} completed`
            : null,
      technicalDetail: step.error_message,
    }));

  // Use actual step timestamps (never bare run.updated_at when ideation is already done)
  const activityCandidates = [
    ...(ideasDone ? [] : [params.run.updated_at]),
    params.run.created_at,
    trendStep?.started_at,
    trendStep?.completed_at,
    ideationStep?.started_at,
    ideationStep?.completed_at,
    runningProductionStep?.started_at,
  ].filter((value): value is string => Boolean(value));
  const lastActivityAt = activityCandidates.sort((a, b) =>
    b.localeCompare(a)
  )[0];

  const totalElapsedMs = activeProcessingElapsedMs;

  const phase: CampaignProgressView["phase"] =
    runFailed || hasOrphanedGenerationStep
      ? "failed"
      : productionActive
        ? "creative_production"
        : ideasDone
          ? "complete"
          : "campaign_ideation";

  const currentOperation =
    ideationOrphan.orphaned
      ? "Ideation stalled — no active processor"
      : trendOrphan.orphaned
        ? "Trend research stalled — no active processor"
        : phase === "campaign_ideation"
          ? researchStatus === "active"
            ? "Researching market trends"
            : ideationStatus === "active" || params.clientResuming
              ? "Generating campaign concepts"
              : validationStatus === "active"
                ? "Validating campaign concepts"
                : "Queued for campaign generation"
          : phase === "creative_production"
            ? runningProductionStep
              ? `Producing creative (${runningProductionStep.step_name.replaceAll("_", " ")})`
              : `Producing creative (${itemCounts.processing} in progress)`
            : phase === "failed"
              ? "Campaign generation failed"
              : "Campaign generation complete";

  const resolvedUserMessage = productionActive
    ? `Producing creatives — ${itemCounts.completed} complete, ${itemCounts.processing} in progress${itemCounts.pendingApproval > 0 ? `, ${itemCounts.pendingApproval} awaiting approval` : ""}.`
    : userMessage;

  const formatBreakdown = params.formatBreakdown ?? {
    image: 0,
    carousel: 0,
    video: 0,
    total: totalConceptCount,
  };

  return {
    runId: params.run.id,
    weekStart: params.run.week_start,
    status: params.run.status,
    createdAt: params.run.created_at,
    updatedAt: params.run.updated_at,
    lockedAt: params.run.locked_at,
    lockedBy: params.run.locked_by,
    ideaCount: params.ideaCount,
    totalConceptCount,
    formatBreakdown,
    itemCounts,
    stages,
    attemptHistory,
    needsProcessing,
    terminal,
    canAuthorizeIdeationRetry,
    canAuthorizeResearchRetry,
    orphanedStage,
    orphanReason,
    phase,
    currentOperation,
    generationStartedAt,
    generationCompletedAt,
    activeOperationStartedAt,
    activeProcessingElapsedMs,
    message: resolvedUserMessage,
    userMessage: resolvedUserMessage,
    technicalDetail,
    health,
    totalElapsedMs,
    attemptElapsedMs,
    lastActivityAt,
    elapsedMs: activeProcessingElapsedMs,
  };
}

export async function loadCampaignProgress(
  runId: string
): Promise<CampaignProgressView | null> {
  const admin = createAdminClient();
  const { data: run, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("content_runs")
        .select(
          "id, week_start, status, created_at, updated_at, locked_at, locked_by"
        )
        .eq("id", runId)
        .maybeSingle(),
    { label: `loadCampaignProgress.run(${runId})` }
  );

  if (error) {
    throw new Error(`Failed to load campaign run: ${error.message}`);
  }
  if (!run) return null;

  const [
    { data: steps, error: stepsError },
    { data: posts, error: postsError },
  ] = await Promise.all([
    withSupabaseTransientRetry(
      async () =>
        await admin
          .from("run_steps")
          .select("*")
          .eq("run_id", runId)
          .order("created_at", { ascending: true }),
      { label: `loadCampaignProgress.steps(${runId})` }
    ),
    withSupabaseTransientRetry(
      async () =>
        await admin
          .from("posts")
          .select("id, content_type, gate1_status, gate2_status, pipeline_stage, offer_validation_status")
          .eq("run_id", runId),
      { label: `loadCampaignProgress.posts(${runId})` }
    ),
  ]);

  if (stepsError) {
    throw new Error(`Failed to load campaign steps: ${stepsError.message}`);
  }
  if (postsError) {
    throw new Error(`Failed to load campaign posts: ${postsError.message}`);
  }

  const allPosts = (posts ?? []) as Array<{
    id: string;
    content_type: string | null;
    gate1_status: string | null;
    gate2_status: string | null;
    pipeline_stage: string | null;
    offer_validation_status?: string | null;
  }>;
  const ideaPosts = allPosts.filter((p) => p.gate1_status === "pending");

  const formatBreakdown: CampaignFormatBreakdown = {
    image: 0,
    carousel: 0,
    video: 0,
    total: allPosts.length,
  };
  const itemCounts: CampaignItemCounts = {
    pendingApproval: 0,
    processing: 0,
    completed: 0,
    held: 0,
    failed: 0,
  };

  for (const post of allPosts) {
    const type = (post.content_type ?? "").trim().toLowerCase();
    if (type === "carousel") formatBreakdown.carousel += 1;
    else if (type === "video") formatBreakdown.video += 1;
    else formatBreakdown.image += 1;

    if (post.offer_validation_status === "held") {
      itemCounts.held += 1;
    } else if (post.pipeline_stage === "failed") {
      itemCounts.failed += 1;
    } else if (post.gate1_status === "pending") {
      itemCounts.pendingApproval += 1;
    } else if (
      post.pipeline_stage === "ready" ||
      post.pipeline_stage === "published"
    ) {
      itemCounts.completed += 1;
    } else if (
      post.gate1_status === "approved" &&
      ["ideation", "copywriting", "visual", "producing"].includes(
        post.pipeline_stage ?? ""
      )
    ) {
      itemCounts.processing += 1;
    }
  }

  return buildCampaignProgressView({
    run,
    steps: (steps ?? []) as RunStep[],
    ideaCount: ideaPosts.length,
    totalConceptCount: allPosts.length,
    formatBreakdown,
    itemCounts,
  });
}
