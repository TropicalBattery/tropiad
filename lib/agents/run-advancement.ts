/**
 * Durable-friendly run advancement scheduling.
 * Posts already persist eligibility (gate1 approved + ideation/null caption).
 * This module prevents lost follow-ups when the run lock is busy while
 * guaranteeing timer deduplication across Next.js route bundles and avoiding
 * continuous `lock_busy` polling loops when no other waiting work exists.
 *
 * Controlled UAT sets isolate_from_cron — do not rely on hosted cron alone.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { withSupabaseTransientRetry } from "@/lib/supabase/resilience";
import { evaluateVideoJobLease } from "@/lib/production/progress";

type RunAdvancementRegistry = {
  deferredTimers: Map<string, ReturnType<typeof setTimeout>>;
  deferredAttempts: Map<string, number>;
  chainInFlight: Set<string>;
};

const REGISTRY_SYMBOL = Symbol.for("tropiad.runAdvancementRegistry");

function getRegistry(): RunAdvancementRegistry {
  const g = globalThis as Record<symbol, RunAdvancementRegistry | undefined>;
  if (!g[REGISTRY_SYMBOL]) {
    g[REGISTRY_SYMBOL] = {
      deferredTimers: new Map(),
      deferredAttempts: new Map(),
      chainInFlight: new Set(),
    };
  }
  return g[REGISTRY_SYMBOL]!;
}

const MAX_LOCK_BUSY_ATTEMPTS = 8;
const MAX_DEFERRED_DELAY_MS = 30_000;

export type AdvanceRunResult = {
  runId: string;
  status: string;
  advanced: boolean;
  deferred?: boolean;
  remainingEligible?: number;
};

/**
 * Count approved non-terminal posts in a run that still need production work.
 */
export async function countEligibleProductionPosts(
  runId: string
): Promise<number> {
  const admin = createAdminClient();
  const { data, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("posts")
        .select(
          "id, pipeline_stage, content_type, caption, video_url, branded_video_url, image_url"
        )
        .eq("run_id", runId)
        .eq("gate1_status", "approved"),
    { label: `countEligibleProductionPosts(${runId})` }
  );

  if (error) {
    console.error("[run-advancement] eligible query failed:", error.message);
    return 0;
  }

  return (data ?? []).filter((post) => {
    if (
      ["ready", "failed", "rejected", "published", "archived"].includes(
        post.pipeline_stage
      )
    ) {
      return false;
    }
    return (
      post.pipeline_stage === "ideation" ||
      post.pipeline_stage === "visual" ||
      post.pipeline_stage === "copywriting" ||
      post.pipeline_stage === "producing"
    );
  }).length;
}

/**
 * Count approved posts that are genuinely WAITING to be picked up — excluding
 * video posts already being actively produced under a valid non-expired lease.
 * Used to decide whether `lock_busy` even needs a deferred follow-up.
 */
export async function countWaitingProductionPosts(
  runId: string
): Promise<number> {
  const admin = createAdminClient();
  const { data: posts, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("posts")
        .select("id, pipeline_stage, content_type")
        .eq("run_id", runId)
        .eq("gate1_status", "approved"),
    { label: `countWaitingProductionPosts(${runId})` }
  );

  if (error) {
    console.error("[run-advancement] waiting query failed:", error.message);
    return 0;
  }

  const candidatePosts = (posts ?? []).filter(
    (p) =>
      p.pipeline_stage === "ideation" ||
      p.pipeline_stage === "visual" ||
      p.pipeline_stage === "copywriting" ||
      p.pipeline_stage === "producing"
  );

  if (candidatePosts.length === 0) return 0;

  const producingVideoIds = candidatePosts
    .filter(
      (p) =>
        p.pipeline_stage === "producing" &&
        p.content_type.trim().toLowerCase() === "video"
    )
    .map((p) => p.id);

  const activelyLeasedIds = new Set<string>();
  if (producingVideoIds.length > 0) {
    const { data: jobs } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .schema("ads")
          .from("video_render_jobs")
          .select("post_id, state, lease_token, lease_expires_at, updated_at")
          .in("post_id", producingVideoIds)
          .order("created_at", { ascending: false }),
      { label: `countWaitingProductionPosts.jobs(${runId})` }
    );

    const seen = new Set<string>();
    for (const raw of (jobs ?? []) as Array<{
      post_id: string;
      state: string | null;
      lease_token: string | null;
      lease_expires_at: string | null;
      updated_at: string | null;
    }>) {
      if (seen.has(raw.post_id)) continue;
      seen.add(raw.post_id);
      const lease = evaluateVideoJobLease({
        state: raw.state,
        leaseToken: raw.lease_token,
        leaseExpiresAt: raw.lease_expires_at,
        updatedAt: raw.updated_at,
      });
      if (lease.hasValidLease) {
        activelyLeasedIds.add(raw.post_id);
      }
    }
  }

  return candidatePosts.filter((p) => {
    if (p.pipeline_stage === "producing") {
      // A producing post with an active video lease is NOT waiting for pickup;
      // the lock holder will call chainAdvanceIfRemaining automatically when done.
      if (activelyLeasedIds.has(p.id)) return false;
      // Non-video producing posts are already being executed by the lock holder.
      if (p.content_type.trim().toLowerCase() !== "video") return false;
    }
    return true;
  }).length;
}

export function clearDeferredAdvance(
  runId: string,
  options?: { resetAttempts?: boolean }
): void {
  const reg = getRegistry();
  const existing = reg.deferredTimers.get(runId);
  if (existing) {
    clearTimeout(existing);
    reg.deferredTimers.delete(runId);
  }
  if (options?.resetAttempts) {
    reg.deferredAttempts.delete(runId);
  }
}

/**
 * Schedule another advanceRun attempt after a delay (lock contention / chain).
 * Deduplicated per `runId` across route bundles via globalThis registry.
 * Uses bounded exponential backoff for `lock_busy` so active renders do not
 * accumulate competing timers or spam logs.
 */
export function scheduleDeferredAdvance(
  runId: string,
  delayMs = 2500,
  reason = "lock_busy",
  options?: { force?: boolean }
): boolean {
  const reg = getRegistry();

  // Deduplicate: if a timer is already pending for this run and not forced, keep it.
  if (reg.deferredTimers.has(runId) && !options?.force) {
    return false;
  }

  let effectiveDelay = delayMs;
  if (reason === "lock_busy") {
    const attempts = (reg.deferredAttempts.get(runId) ?? 0) + 1;
    if (attempts > MAX_LOCK_BUSY_ATTEMPTS) {
      // Stop polling — the active lock holder calls chainAdvanceIfRemaining
      // automatically the moment it releases the campaign lock.
      return false;
    }
    reg.deferredAttempts.set(runId, attempts);
    effectiveDelay = Math.min(
      delayMs * Math.pow(2, Math.min(attempts - 1, 3)),
      MAX_DEFERRED_DELAY_MS
    );
  } else {
    reg.deferredAttempts.delete(runId);
  }

  clearDeferredAdvance(runId);
  console.info(
    `[run-advancement] scheduling deferred advance for ${runId} in ${effectiveDelay}ms (${reason})`
  );

  const timer = setTimeout(() => {
    reg.deferredTimers.delete(runId);
    void (async () => {
      try {
        const { advanceRun } = await import("@/lib/agents/run-processor");
        await advanceRun(runId);
      } catch (err) {
        console.error(
          `[run-advancement] deferred advance failed for ${runId}:`,
          err
        );
        scheduleDeferredAdvance(
          runId,
          Math.min(effectiveDelay * 2, MAX_DEFERRED_DELAY_MS),
          "retry_after_error"
        );
      }
    })();
  }, effectiveDelay);

  reg.deferredTimers.set(runId, timer);
  return true;
}

/**
 * After a lock-holding advance completes, chain if more waiting work remains.
 */
export async function chainAdvanceIfRemaining(
  runId: string,
  options?: { processedPostId?: string | null }
): Promise<void> {
  const reg = getRegistry();
  if (reg.chainInFlight.has(runId)) return;
  reg.chainInFlight.add(runId);
  try {
    reg.deferredAttempts.delete(runId);
    const remaining = await countWaitingProductionPosts(runId);
    if (remaining <= 0) {
      clearDeferredAdvance(runId, { resetAttempts: true });
      return;
    }
    scheduleDeferredAdvance(
      runId,
      750,
      options?.processedPostId
        ? `chain_after_${options.processedPostId}`
        : "chain_remaining",
      { force: true }
    );
  } finally {
    reg.chainInFlight.delete(runId);
  }
}

/** Fire-and-forget entry used by approve/edit/resume routes. */
export function kickAdvanceRun(runId: string): void {
  void (async () => {
    try {
      const { advanceRun } = await import("@/lib/agents/run-processor");
      const result = await advanceRun(runId);
      if (!result.advanced) {
        const remaining = await countWaitingProductionPosts(runId);
        if (remaining > 0) {
          scheduleDeferredAdvance(runId, 5000, "lock_busy");
        }
      }
    } catch (err) {
      console.error(`[run-advancement] kickAdvanceRun failed for ${runId}:`, err);
      scheduleDeferredAdvance(runId, 5000, "kick_error");
    }
  })();
}

export async function runHasEligibleProduction(runId: string): Promise<boolean> {
  return (await countEligibleProductionPosts(runId)) > 0;
}

/** Inspection helper for tests and diagnostics. */
export function getDeferredAdvanceStats(runId: string): {
  hasPendingTimer: boolean;
  lockBusyAttempts: number;
} {
  const reg = getRegistry();
  return {
    hasPendingTimer: reg.deferredTimers.has(runId),
    lockBusyAttempts: reg.deferredAttempts.get(runId) ?? 0,
  };
}

/** Test-only reset helper to avoid cross-test timer leakage. */
export function resetDeferredAdvanceStateForTests(): void {
  const reg = getRegistry();
  for (const timer of Array.from(reg.deferredTimers.values())) {
    clearTimeout(timer);
  }
  reg.deferredTimers.clear();
  reg.deferredAttempts.clear();
  reg.chainInFlight.clear();
}
