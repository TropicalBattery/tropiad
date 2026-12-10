// Server-only: do not import this module into client components.

import { createAdminClient } from "@/lib/supabase/admin";
import { withSupabaseTransientRetry } from "@/lib/supabase/resilience";
import type { Json, RunStep } from "@/lib/supabase/types";

/** Generous enough that an in-progress Claude/Flux/Veo call is never reaped. */
export const STEP_RUNNING_TIMEOUT_MS = 10 * 60 * 1000;

/** Matches acquireRunLock stale threshold — an expired lock signals a crashed/restarted worker. */
export const RUN_LOCK_STALE_MS = 10 * 60 * 1000;

/**
 * Grace window before treating an unlocked `pending` run with a `running` step
 * as orphaned (prevents false positives during lock/step write handoffs).
 */
export const ORPHAN_UNLOCKED_GRACE_MS = 15 * 1000;

/** After this many failed/reaped attempts, fail the post instead of retrying. */
export const STEP_MAX_ATTEMPTS = 3;

const REAP_ERROR_MESSAGE =
  "Reaped: step exceeded running timeout or lost active worker ownership";

const PRODUCTION_STEP_NAMES = ["caption_generation", "visual_production"] as const;
const GENERATION_STEP_NAMES = ["trend_research", "ideation"] as const;

export type OrphanReason =
  | "lock_released_without_completion"
  | "stale_lock"
  | "step_timeout";

export type OrphanStepDetection =
  | { orphaned: false; reason: null }
  | { orphaned: true; reason: OrphanReason };

export type ReapedRunStep = {
  id: string;
  run_id: string;
  step_name: string;
  attempt_count: number;
};

export type ReapOrphanedStepsResult = {
  reaped: ReapedRunStep[];
  postsFailed: string[];
  postsReset: string[];
};

function truncateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.slice(0, 500);
}

/**
 * Pure detector for orphaned `running` steps using run ownership (`locked_by`),
 * lock status (`locked_at`), and processing timestamps.
 */
export function detectOrphanedRunningStep(params: {
  run: {
    status: string;
    locked_at: string | null;
    locked_by: string | null;
    updated_at: string;
  };
  step: Pick<RunStep, "status" | "started_at" | "created_at"> | null;
  nowMs?: number;
}): OrphanStepDetection {
  const { run, step } = params;
  if (!step || step.status !== "running") {
    return { orphaned: false, reason: null };
  }

  const nowMs = params.nowMs ?? Date.now();
  const stepStartedMs = Date.parse(step.started_at ?? step.created_at);
  const runUpdatedMs = Date.parse(run.updated_at);
  const lockedAtMs = run.locked_at ? Date.parse(run.locked_at) : Number.NaN;

  // 1. Step has been running longer than the hard running timeout.
  if (
    !Number.isNaN(stepStartedMs) &&
    nowMs - stepStartedMs >= STEP_RUNNING_TIMEOUT_MS
  ) {
    return { orphaned: true, reason: "step_timeout" };
  }

  // 2. Lock exists but is stale (worker crashed or app restarted while holding lock).
  if (
    run.locked_at &&
    !Number.isNaN(lockedAtMs) &&
    nowMs - lockedAtMs >= RUN_LOCK_STALE_MS
  ) {
    return { orphaned: true, reason: "stale_lock" };
  }

  // 3. No active lock owner while step is still marked running (e.g. error
  // handler failed to persist step failure before finally cleared the lock).
  const hasActiveOwner = Boolean(run.locked_at || run.locked_by);
  if (!hasActiveOwner && run.status === "pending") {
    const anchorMs = Math.max(
      Number.isNaN(stepStartedMs) ? 0 : stepStartedMs,
      Number.isNaN(runUpdatedMs) ? 0 : runUpdatedMs
    );
    if (anchorMs > 0 && nowMs - anchorMs >= ORPHAN_UNLOCKED_GRACE_MS) {
      return { orphaned: true, reason: "lock_released_without_completion" };
    }
  }

  return { orphaned: false, reason: null };
}

export async function getStepStatus(
  runId: string,
  stepName: string
): Promise<RunStep | null> {
  const admin = createAdminClient();
  const { data, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("run_steps")
        .select("*")
        .eq("run_id", runId)
        .eq("step_name", stepName)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    { label: `getStepStatus(${stepName})` }
  );

  if (error) {
    throw new Error(`Failed to fetch run step: ${error.message}`);
  }

  return data;
}

export async function startStep(
  runId: string,
  stepName: string,
  inputJson?: Record<string, unknown>
): Promise<string> {
  const admin = createAdminClient();
  const existing = await getStepStatus(runId, stepName);
  const now = new Date().toISOString();

  if (existing?.status === "failed") {
    const { data, error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("run_steps")
          .update({
            status: "running",
            attempt_count: (existing.attempt_count ?? 0) + 1,
            started_at: now,
            input_json: (inputJson ?? existing.input_json) as Json | null,
            error_message: null,
            completed_at: null,
          })
          .eq("id", existing.id)
          .select("id")
          .single(),
      { label: `startStep.restart(${stepName})` }
    );

    if (error || !data) {
      throw new Error(
        error?.message ?? "Failed to restart failed run step."
      );
    }

    return data.id;
  }

  const { data, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("run_steps")
        .insert({
          run_id: runId,
          step_name: stepName,
          status: "running",
          attempt_count: 1,
          started_at: now,
          input_json: (inputJson ?? null) as Json | null,
        })
        .select("id")
        .single(),
    { label: `startStep.insert(${stepName})` }
  );

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to start run step.");
  }

  return data.id;
}

export async function completeStep(
  stepId: string,
  outputJson?: Record<string, unknown>,
  costUsd?: number
): Promise<void> {
  const admin = createAdminClient();
  const { error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("run_steps")
        .update({
          status: "succeeded",
          completed_at: new Date().toISOString(),
          output_json: (outputJson ?? null) as Json | null,
          cost_usd: costUsd ?? 0,
        })
        .eq("id", stepId),
    { label: `completeStep(${stepId})` }
  );

  if (error) {
    throw new Error(`Failed to complete run step: ${error.message}`);
  }
}

export async function failStep(
  stepId: string,
  error: unknown,
  outputJson?: Record<string, unknown>
): Promise<void> {
  const admin = createAdminClient();
  const { error: updateError } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("run_steps")
        .update({
          status: "failed",
          completed_at: new Date().toISOString(),
          error_message: truncateError(error),
          ...(outputJson
            ? { output_json: outputJson as Json }
            : {}),
        })
        .eq("id", stepId),
    { label: `failStep(${stepId})` }
  );

  if (updateError) {
    throw new Error(`Failed to mark run step failed: ${updateError.message}`);
  }
}

/**
 * Safely transition an orphaned `running` generation step and its parent run to
 * `failed` without discarding prior completed stages (`trend_brief`, `trend_research`)
 * or triggering any provider request.
 */
export async function reconcileOrphanedRunStep(params: {
  runId: string;
  step: Pick<RunStep, "id" | "step_name" | "attempt_count" | "output_json">;
  reason: OrphanReason;
}): Promise<{ stepUpdated: boolean; runUpdated: boolean }> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const existingOutput =
    params.step.output_json &&
    typeof params.step.output_json === "object" &&
    !Array.isArray(params.step.output_json)
      ? (params.step.output_json as Record<string, unknown>)
      : {};

  const errorMessage =
    params.reason === "lock_released_without_completion"
      ? `Interrupted during ${params.step.step_name} (worker lock cleared before step completion); reconciled for explicit operator retry.`
      : params.reason === "stale_lock"
        ? `Interrupted during ${params.step.step_name} (stale worker lock after timeout or restart); reconciled for explicit operator retry.`
        : `Interrupted during ${params.step.step_name} (step exceeded running timeout); reconciled for explicit operator retry.`;

  let stepUpdated = false;
  let runUpdated = false;

  try {
    const { data, error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("run_steps")
          .update({
            status: "failed",
            completed_at: now,
            error_message: errorMessage,
            output_json: {
              ...existingOutput,
              reconciled_orphan: true,
              orphan_reason: params.reason,
              provider_outcome_uncertain: true,
              reconciled_at: now,
            } as Json,
          })
          .eq("id", params.step.id)
          .eq("status", "running")
          .select("id")
          .maybeSingle(),
      { label: `reconcileOrphanedRunStep.step(${params.step.id})` }
    );
    if (!error && data) {
      stepUpdated = true;
    } else if (error) {
      console.error(
        `[reconcileOrphanedRunStep] Failed to mark step ${params.step.id} failed:`,
        error.message
      );
    }
  } catch (err) {
    console.error(
      `[reconcileOrphanedRunStep] Step update threw for ${params.step.id}:`,
      err
    );
  }

  try {
    const { data, error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            status: "failed",
            locked_at: null,
            locked_by: null,
            updated_at: now,
          })
          .eq("id", params.runId)
          .eq("status", "pending")
          .select("id")
          .maybeSingle(),
      { label: `reconcileOrphanedRunStep.run(${params.runId})` }
    );
    if (!error && data) {
      runUpdated = true;
    } else if (error) {
      console.error(
        `[reconcileOrphanedRunStep] Failed to mark run ${params.runId} failed:`,
        error.message
      );
    }
  } catch (err) {
    console.error(
      `[reconcileOrphanedRunStep] Run update threw for ${params.runId}:`,
      err
    );
  }

  return { stepUpdated, runUpdated };
}

function resetStageForStep(stepName: string): "ideation" | "visual" {
  return stepName === "caption_generation" ? "ideation" : "visual";
}

/**
 * Mark orphaned running steps failed so generation steps require explicit retry
 * (preventing duplicate Claude spend) and production steps reset cleanly.
 */
export async function reapOrphanedSteps(nowMs = Date.now()): Promise<ReapOrphanedStepsResult> {
  const admin = createAdminClient();
  const now = new Date(nowMs).toISOString();

  const { data: runningSteps, error: loadError } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("run_steps")
        .select("id, run_id, step_name, status, attempt_count, started_at, created_at, input_json, output_json")
        .eq("status", "running"),
    { label: "reapOrphanedSteps.loadRunning" }
  );

  if (loadError) {
    throw new Error(`Failed to load running steps: ${loadError.message}`);
  }

  const candidates = runningSteps ?? [];
  if (candidates.length === 0) {
    return { reaped: [], postsFailed: [], postsReset: [] };
  }

  const runIds = Array.from(new Set(candidates.map((s) => s.run_id)));
  const { data: runs, error: runsError } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("content_runs")
        .select("id, status, locked_at, locked_by, updated_at")
        .in("id", runIds),
    { label: "reapOrphanedSteps.loadRuns" }
  );

  if (runsError) {
    throw new Error(`Failed to load parent runs for orphan check: ${runsError.message}`);
  }

  const runMap = new Map(
    (runs ?? []).map((r) => [r.id, r])
  );

  const reaped: ReapedRunStep[] = [];
  const postsFailed: string[] = [];
  const postsReset: string[] = [];

  for (const step of candidates) {
    const parentRun = runMap.get(step.run_id);
    const detection = parentRun
      ? detectOrphanedRunningStep({ run: parentRun, step, nowMs })
      : Date.now() - Date.parse(step.started_at ?? step.created_at) >= STEP_RUNNING_TIMEOUT_MS
        ? ({ orphaned: true, reason: "step_timeout" } as const)
        : ({ orphaned: false, reason: null } as const);

    if (!detection.orphaned) {
      continue;
    }

    const attemptCount = step.attempt_count ?? 1;

    if (
      GENERATION_STEP_NAMES.includes(
        step.step_name as (typeof GENERATION_STEP_NAMES)[number]
      )
    ) {
      const outcome = await reconcileOrphanedRunStep({
        runId: step.run_id,
        step,
        reason: detection.reason,
      });
      if (outcome.stepUpdated) {
        reaped.push({
          id: step.id,
          run_id: step.run_id,
          step_name: step.step_name,
          attempt_count: attemptCount,
        });
      }
      continue;
    }

    const { error: failError } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("run_steps")
          .update({
            status: "failed",
            completed_at: now,
            error_message: REAP_ERROR_MESSAGE,
            attempt_count: attemptCount,
          })
          .eq("id", step.id)
          .eq("status", "running"),
      { label: `reapOrphanedSteps.failStep(${step.id})` }
    );

    if (failError) {
      console.warn(
        `[reapOrphanedSteps] Failed to reap step ${step.id}: ${failError.message}`
      );
      continue;
    }

    reaped.push({
      id: step.id,
      run_id: step.run_id,
      step_name: step.step_name,
      attempt_count: attemptCount,
    });

    if (
      !PRODUCTION_STEP_NAMES.includes(
        step.step_name as (typeof PRODUCTION_STEP_NAMES)[number]
      )
    ) {
      continue;
    }

    const inputJson =
      step.input_json &&
      typeof step.input_json === "object" &&
      !Array.isArray(step.input_json)
        ? (step.input_json as Record<string, unknown>)
        : null;
    const linkedPostId =
      typeof inputJson?.postId === "string" ? inputJson.postId : null;

    let producingQuery = admin
      .from("posts")
      .select("id")
      .eq("run_id", step.run_id)
      .eq("pipeline_stage", "producing");

    if (linkedPostId) {
      producingQuery = producingQuery.eq("id", linkedPostId);
    }

    const { data: producingPosts, error: postsError } = await producingQuery;

    if (postsError) {
      console.warn(
        `[reapOrphanedSteps] Failed to load producing posts for run ${step.run_id}: ${postsError.message}`
      );
      continue;
    }

    if (!producingPosts || producingPosts.length === 0) {
      continue;
    }

    const postIds = producingPosts.map((post) => post.id);

    if (attemptCount >= STEP_MAX_ATTEMPTS) {
      const { error: failPostsError } = await admin
        .from("posts")
        .update({
          pipeline_stage: "failed",
          error_message: `Production step '${step.step_name}' failed after ${attemptCount} attempts (likely timeout or quota).`,
          updated_at: now,
        })
        .in("id", postIds)
        .eq("pipeline_stage", "producing");

      if (failPostsError) {
        console.warn(
          `[reapOrphanedSteps] Failed to fail posts for run ${step.run_id}: ${failPostsError.message}`
        );
        continue;
      }

      postsFailed.push(...postIds);
      continue;
    }

    const resetStage = resetStageForStep(step.step_name);
    const { error: resetError } = await admin
      .from("posts")
      .update({
        pipeline_stage: resetStage,
        error_message: null,
        updated_at: now,
      })
      .in("id", postIds)
      .eq("pipeline_stage", "producing");

    if (resetError) {
      console.warn(
        `[reapOrphanedSteps] Failed to reset posts for run ${step.run_id}: ${resetError.message}`
      );
      continue;
    }

    postsReset.push(...postIds);
  }

  return { reaped, postsFailed, postsReset };
}
