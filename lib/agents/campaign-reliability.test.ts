import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildCampaignProgressView } from "@/lib/agents/campaign-progress";
import { getAnthropicClient } from "@/lib/agents/config";
import {
  detectOrphanedRunningStep,
  ORPHAN_UNLOCKED_GRACE_MS,
  RUN_LOCK_STALE_MS,
} from "@/lib/agents/run-steps";
import {
  BASE_POLL_MS,
  computeNextPollDelayMs,
  MAX_POLL_BACKOFF_MS,
} from "@/lib/hooks/use-campaign-generation";
import {
  isTransientNetworkError,
  isUncertainProviderOutcomeError,
  withSupabaseTransientRetry,
  withTransientRetry,
} from "@/lib/supabase/resilience";
import type { RunStep } from "@/lib/supabase/types";

function makeStep(
  overrides: Partial<RunStep> & Pick<RunStep, "step_name" | "status">
): RunStep {
  return {
    id: overrides.id ?? `${overrides.step_name}-step`,
    run_id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
    step_name: overrides.step_name,
    status: overrides.status,
    attempt_count: overrides.attempt_count ?? 1,
    input_json: null,
    output_json: overrides.output_json ?? null,
    error_message: overrides.error_message ?? null,
    started_at: overrides.started_at ?? "2026-12-10T13:21:47.176Z",
    completed_at: overrides.completed_at ?? null,
    created_at: overrides.created_at ?? "2026-12-10T13:17:01.746Z",
  } as RunStep;
}

function makeConnectTimeoutError() {
  const cause = Object.assign(new Error("Connect Timeout Error"), {
    name: "ConnectTimeoutError",
    code: "UND_ERR_CONNECT_TIMEOUT",
  });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

describe("transient connectivity & resilience helpers", () => {
  it("classifies UND_ERR_CONNECT_TIMEOUT and AuthRetryableFetchError as transient", () => {
    expect(isTransientNetworkError(makeConnectTimeoutError())).toBe(true);
    expect(
      isTransientNetworkError({
        name: "AuthRetryableFetchError",
        message: "fetch failed",
      })
    ).toBe(true);
    expect(
      isTransientNetworkError({
        message: "TypeError: fetch failed",
        details: "ConnectTimeoutError: UND_ERR_CONNECT_TIMEOUT",
      })
    ).toBe(true);
    expect(
      isTransientNetworkError(new Error("Invalid JWT token"))
    ).toBe(false);
  });

  it("retries bounded transient failures with exponential backoff and stops on non-transient errors", async () => {
    const delays: number[] = [];
    let attempts = 0;

    const value = await withTransientRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) throw makeConnectTimeoutError();
        return "recovered";
      },
      {
        maxAttempts: 3,
        baseDelayMs: 100,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }
    );

    expect(value).toBe("recovered");
    expect(attempts).toBe(3);
    expect(delays).toEqual([100, 200]);

    let authAttempts = 0;
    await expect(
      withTransientRetry(
        async () => {
          authAttempts += 1;
          throw new Error("invalid_grant");
        },
        { maxAttempts: 3, baseDelayMs: 100, sleep: async () => {} }
      )
    ).rejects.toThrow("invalid_grant");
    expect(authAttempts).toBe(1);
  });

  it("retries Supabase result errors wrapping transient fetch failures", async () => {
    const delays: number[] = [];
    let calls = 0;

    const res = await withSupabaseTransientRetry(
      async () => {
        calls += 1;
        if (calls === 1) {
          return {
            data: null,
            error: {
              message: "TypeError: fetch failed",
              details: "UND_ERR_CONNECT_TIMEOUT",
            },
          };
        }
        return { data: { id: "ok" }, error: null };
      },
      {
        maxAttempts: 3,
        baseDelayMs: 150,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }
    );

    expect(res.error).toBeNull();
    expect(res.data).toEqual({ id: "ok" });
    expect(calls).toBe(2);
    expect(delays).toEqual([150]);
  });

  it("configures Anthropic client with maxRetries: 0 to prevent silent duplicate Claude calls", () => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";
    try {
      const client = getAnthropicClient();
      expect(client.maxRetries).toBe(0);
      expect(client.timeout).toBeGreaterThanOrEqual(10_000);
      expect(client.timeout).toBeLessThanOrEqual(300_000);
    } finally {
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
    }
  });
});

describe("orphaned step detection & campaign activity presentation", () => {
  it("detects an unlocked pending run with a running ideation step past grace window", () => {
    const stepStarted = "2026-12-10T13:21:47.176Z";
    const lockCleared = "2026-12-10T13:22:30.312Z";
    const run = {
      id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
      week_start: "2099-12-20",
      status: "pending",
      created_at: "2026-12-10T13:11:34.177Z",
      updated_at: lockCleared,
      locked_at: null,
      locked_by: null,
    };
    const steps: RunStep[] = [
      makeStep({
        step_name: "trend_research",
        status: "succeeded",
        started_at: "2026-12-10T13:11:40.628Z",
        completed_at: "2026-12-10T13:12:44.322Z",
      }),
      makeStep({
        step_name: "ideation",
        status: "running",
        attempt_count: 2,
        started_at: stepStarted,
      }),
    ];

    // Inside grace window (< 15s) -> not yet orphaned
    const withinGrace = detectOrphanedRunningStep({
      run,
      step: steps[1],
      nowMs: Date.parse(lockCleared) + ORPHAN_UNLOCKED_GRACE_MS - 1_000,
    });
    expect(withinGrace.orphaned).toBe(false);

    // Past grace window -> orphaned, terminal, stalled, actionable retry, NO auto-process
    const afterGraceMs = Date.parse(lockCleared) + ORPHAN_UNLOCKED_GRACE_MS + 5_000;
    const view = buildCampaignProgressView({
      run,
      steps,
      ideaCount: 0,
      nowMs: afterGraceMs,
    });

    expect(view.orphanedStage).toBe("ideation");
    expect(view.orphanReason).toBe("lock_released_without_completion");
    expect(view.health).toBe("stalled");
    expect(view.terminal).toBe(true);
    expect(view.needsProcessing).toBe(false);
    expect(view.canAuthorizeIdeationRetry).toBe(true);
    expect(view.stages[0].status).toBe("completed");
    expect(view.stages[1].status).toBe("failed");
    expect(view.stages[2].status).toBe("pending");
    expect(view.stages[3].status).toBe("pending");
    expect(view.userMessage).toMatch(/trend research is preserved/i);
  });

  it("detects an application restart during generation via stale lock", () => {
    const lockedAt = "2026-12-10T13:20:00.000Z";
    const afterRestartMs = Date.parse(lockedAt) + RUN_LOCK_STALE_MS + 5_000;
    const run = {
      id: "run-restart",
      week_start: "2099-12-20",
      status: "pending",
      created_at: "2026-12-10T13:15:00.000Z",
      updated_at: lockedAt,
      locked_at: lockedAt,
      locked_by: "old-process-pid",
    };
    const steps: RunStep[] = [
      makeStep({
        step_name: "trend_research",
        status: "succeeded",
        started_at: "2026-12-10T13:15:05.000Z",
        completed_at: "2026-12-10T13:16:00.000Z",
      }),
      makeStep({
        step_name: "ideation",
        status: "running",
        started_at: "2026-12-10T13:20:02.000Z",
      }),
    ];

    const view = buildCampaignProgressView({
      run,
      steps,
      ideaCount: 0,
      nowMs: afterRestartMs,
    });

    expect(view.orphanedStage).toBe("ideation");
    expect(view.health).toBe("stalled");
    expect(view.terminal).toBe(true);
    expect(view.needsProcessing).toBe(false);
    expect(view.canAuthorizeIdeationRetry).toBe(true);
  });

  it("applies exponential polling backoff during connectivity failures and caps at 30s", () => {
    expect(computeNextPollDelayMs(0)).toBe(BASE_POLL_MS);
    expect(computeNextPollDelayMs(1)).toBe(4_000);
    expect(computeNextPollDelayMs(2)).toBe(8_000);
    expect(computeNextPollDelayMs(3)).toBe(16_000);
    expect(computeNextPollDelayMs(4)).toBe(MAX_POLL_BACKOFF_MS);
    expect(computeNextPollDelayMs(10)).toBe(MAX_POLL_BACKOFF_MS);
  });
});

describe("auth connectivity vs authentication failure distinction", () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("returns 503 (never 401 and never grants access) when Supabase Auth times out transiently", async () => {
    const getUser = vi.fn().mockResolvedValue({
      data: { user: null },
      error: Object.assign(new Error("fetch failed"), {
        name: "AuthRetryableFetchError",
        cause: makeConnectTimeoutError().cause,
      }),
    });

    vi.doMock("@/lib/supabase/server", () => ({
      createServerClient: vi.fn().mockResolvedValue({
        auth: { getUser },
      }),
      createAdminClient: vi.fn(),
    }));

    const { getSessionUserResult, requireOperatorSession } = await import(
      "@/lib/auth/session"
    );

    const lookup = await getSessionUserResult({
      maxAttempts: 2,
      baseDelayMs: 10,
      sleep: async () => {},
    });
    expect(lookup.status).toBe("unavailable");
    expect(getUser).toHaveBeenCalledTimes(2);

    // requireOperatorSession returns fail-closed 503 with transient flag
    const guard = await requireOperatorSession();
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.response.status).toBe(503);
      const body = await guard.response.json();
      expect(body.transient).toBe(true);
      expect(body.code).toBe("AUTH_CONNECTIVITY_UNAVAILABLE");
    }
  });

  it("returns strict 401 when no user session exists (genuine auth failure)", async () => {
    const getUser = vi.fn().mockResolvedValue({
      data: { user: null },
      error: null,
    });

    vi.doMock("@/lib/supabase/server", () => ({
      createServerClient: vi.fn().mockResolvedValue({
        auth: { getUser },
      }),
      createAdminClient: vi.fn(),
    }));

    const { requireOperatorSession } = await import("@/lib/auth/session");
    const guard = await requireOperatorSession();
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.response.status).toBe(401);
    }
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});

describe("handlePendingRun hardened error handling, Claude timeout & trend preservation", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("@/lib/supabase/admin");
    vi.doUnmock("@/lib/agents/run-steps");
    vi.doUnmock("@/lib/agents/trend-scout");
    vi.doUnmock("@/lib/agents/copywriter");
    vi.doUnmock("@/lib/agents/visual");
    vi.doUnmock("@/lib/agents/scheduler");
    vi.doUnmock("resend");
    vi.doUnmock("@/lib/phase3-uat/controlled");
    vi.doUnmock("@/lib/phase3-uat/product-allowlist");
    vi.doUnmock("@/lib/agents/run-advancement");
    vi.resetModules();
  });

  it("marks content_runs failed even when failStep throws a Supabase connection timeout AND preserves completed trend research", async () => {
    const runStatusUpdates: Array<Record<string, unknown>> = [];
    const runTrendScout = vi.fn();
    const generateConcepts = vi
      .fn()
      .mockRejectedValue(new Error("Request timed out after 120000ms"));
    const failStep = vi.fn().mockRejectedValue(makeConnectTimeoutError());
    const startStep = vi.fn().mockResolvedValue("ideation-step-id");
    const getStepStatus = vi
      .fn()
      .mockImplementation(async (_runId: string, name: string) => {
        if (name === "trend_research") {
          return makeStep({
            step_name: "trend_research",
            status: "succeeded",
            completed_at: "2026-12-10T13:12:44.322Z",
          });
        }
        return makeStep({
          step_name: "ideation",
          status: "failed",
          attempt_count: 1,
        });
      });

    const mockRun = {
      id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
      company_id: "company-1",
      week_start: "2099-12-20",
      status: "pending",
      locked_at: null,
      locked_by: null,
      trend_brief: {
        generated_at: "2026-12-10T13:12:44.000Z",
        industry: "Automotive",
        raw_text: "8 angles",
        fallback_used: false,
        angles: Array.from({ length: 8 }, (_, i) => ({
          title: `Angle ${i + 1}`,
          summary: "Summary",
        })),
      },
      created_at: "2026-12-10T13:11:34.177Z",
      updated_at: "2026-12-10T13:12:44.322Z",
    };

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === "content_runs") {
          return {
            update: vi.fn((payload: Record<string, unknown>) => {
              runStatusUpdates.push(payload);
              const chain = {
                eq: vi.fn(() => chain),
                neq: vi.fn(() => chain),
                or: vi.fn(() => chain),
                select: vi.fn(() => chain),
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { ...mockRun, ...payload },
                  error: null,
                }),
                then: (resolve: (v: unknown) => void) =>
                  resolve({ data: null, error: null }),
              };
              return chain;
            }),
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: { status: "pending" },
                  error: null,
                }),
              })),
            })),
          };
        }
        if (table === "brand_configs") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: { company_id: "company-1", brand_name: "Tropical Battery" },
                  error: null,
                }),
              })),
            })),
          };
        }
        if (table === "posts") {
          return {
            select: vi.fn(() => {
              const chain = {
                eq: vi.fn(() => chain),
                in: vi.fn(() => chain),
                is: vi.fn(() => chain),
                order: vi.fn(() => chain),
                limit: vi.fn(() =>
                  Promise.resolve({ data: [], error: null })
                ),
                then: (resolve: (v: unknown) => void) =>
                  resolve({ count: 0, data: [], error: null }),
              };
              return chain;
            }),
          };
        }
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => Promise.resolve({ data: [], error: null })),
          })),
        };
      }),
    };

    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => mockAdmin,
    }));
    vi.doMock("@/lib/agents/run-steps", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/agents/run-steps")>();
      return {
        ...actual,
        getStepStatus,
        startStep,
        failStep,
        completeStep: vi.fn(),
        reconcileOrphanedRunStep: vi.fn(),
      };
    });
    vi.doMock("@/lib/agents/trend-scout", () => ({
      runTrendScout,
      renderTrendBriefBullets: () => "- angle",
    }));
    vi.doMock("@/lib/agents/copywriter", () => ({
      generateConcepts,
      generateCaption: vi.fn(),
    }));
    vi.doMock("@/lib/agents/visual", () => ({
      markPostFailed: vi.fn(),
      produceVisual: vi.fn(),
    }));
    vi.doMock("@/lib/agents/scheduler", () => ({
      publishPost: vi.fn(),
    }));
    vi.doMock("resend", () => ({
      Resend: vi.fn(),
    }));
    vi.doMock("@/lib/phase3-uat/controlled", () => ({
      isPhase3ControlledUatEnabled: () => true,
      mergeControlledUatTrendBrief: (b: unknown) => b,
    }));
    vi.doMock("@/lib/phase3-uat/product-allowlist", () => ({
      isOverstockControlledUatEnabled: () => false,
    }));
    vi.doMock("@/lib/agents/run-advancement", () => ({
      scheduleDeferredAdvance: vi.fn(),
      clearDeferredAdvance: vi.fn(),
      countWaitingProductionPosts: vi.fn().mockResolvedValue(0),
      chainAdvanceIfRemaining: vi.fn().mockResolvedValue(undefined),
    }));

    const { advanceRun } = await import("@/lib/agents/run-processor");
    const result = await advanceRun(mockRun.id);

    // 1. Trend research was NOT repeated (all 8 angles preserved)
    expect(runTrendScout).not.toHaveBeenCalled();
    // 2. Ideation attempted once and timed out (no duplicate retry!)
    expect(generateConcepts).toHaveBeenCalledTimes(1);
    // 3. Even though failStep threw ConnectTimeoutError, content_runs STILL transitioned to failed
    expect(failStep).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("failed");
    expect(result.advanced).toBe(false);
    expect(runStatusUpdates.some((u) => u.status === "failed")).toBe(true);
    // 4. Lock was cleared in finally
    expect(runStatusUpdates.some((u) => u.locked_at === null && u.locked_by === null)).toBe(
      true
    );
    expect(
      isUncertainProviderOutcomeError(new Error("Request timed out after 120000ms"))
    ).toBe(true);
  }, 30_000);

  it("refuses to launch a duplicate Claude ideation call when an orphaned running ideation step already exists", async () => {
    const generateConcepts = vi.fn();
    const reconcileOrphanedRunStep = vi
      .fn()
      .mockResolvedValue({ stepUpdated: true, runUpdated: true });

    const mockRun = {
      id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
      company_id: "company-1",
      week_start: "2099-12-20",
      status: "pending",
      locked_at: null,
      locked_by: null,
      trend_brief: {
        generated_at: "2026-12-10T13:12:44.000Z",
        industry: "Automotive",
        raw_text: "8 angles",
        fallback_used: false,
        angles: [{ title: "Angle 1", summary: "Summary" }],
      },
      created_at: "2026-12-10T13:11:34.177Z",
      updated_at: "2026-12-10T13:22:30.312Z",
    };

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === "content_runs") {
          return {
            update: vi.fn((payload: Record<string, unknown>) => {
              const chain = {
                eq: vi.fn(() => chain),
                neq: vi.fn(() => chain),
                or: vi.fn(() => chain),
                select: vi.fn(() => chain),
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { ...mockRun, ...payload },
                  error: null,
                }),
                then: (resolve: (v: unknown) => void) =>
                  resolve({ data: null, error: null }),
              };
              return chain;
            }),
          };
        }
        if (table === "brand_configs") {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({
                  data: { company_id: "company-1" },
                  error: null,
                }),
              })),
            })),
          };
        }
        return {
          select: vi.fn(() => {
            const chain = {
              eq: vi.fn(() => chain),
              in: vi.fn(() => chain),
              is: vi.fn(() => chain),
              order: vi.fn(() => chain),
              limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
              then: (resolve: (v: unknown) => void) =>
                resolve({ count: 0, data: [], error: null }),
            };
            return chain;
          }),
        };
      }),
    };

    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => mockAdmin,
    }));
    vi.doMock("@/lib/agents/run-steps", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/agents/run-steps")>();
      return {
        ...actual,
        getStepStatus: vi.fn().mockImplementation(async (_r: string, name: string) => {
          if (name === "trend_research") {
            return makeStep({ step_name: "trend_research", status: "succeeded" });
          }
          return makeStep({
            step_name: "ideation",
            status: "running",
            attempt_count: 2,
          });
        }),
        reconcileOrphanedRunStep,
        startStep: vi.fn(),
        failStep: vi.fn(),
        completeStep: vi.fn(),
      };
    });
    vi.doMock("@/lib/agents/copywriter", () => ({
      generateConcepts,
      generateCaption: vi.fn(),
    }));
    vi.doMock("@/lib/agents/visual", () => ({
      markPostFailed: vi.fn(),
      produceVisual: vi.fn(),
    }));
    vi.doMock("@/lib/agents/scheduler", () => ({
      publishPost: vi.fn(),
    }));
    vi.doMock("resend", () => ({
      Resend: vi.fn(),
    }));
    vi.doMock("@/lib/agents/trend-scout", () => ({
      runTrendScout: vi.fn(),
      renderTrendBriefBullets: () => "- angle",
    }));
    vi.doMock("@/lib/agents/run-advancement", () => ({
      scheduleDeferredAdvance: vi.fn(),
      clearDeferredAdvance: vi.fn(),
      countWaitingProductionPosts: vi.fn().mockResolvedValue(0),
      chainAdvanceIfRemaining: vi.fn().mockResolvedValue(undefined),
    }));

    const { advanceRun } = await import("@/lib/agents/run-processor");
    const result = await advanceRun(mockRun.id);

    expect(generateConcepts).not.toHaveBeenCalled();
    expect(reconcileOrphanedRunStep).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("failed");
    expect(result.advanced).toBe(false);
  }, 30_000);
});

describe("POST /campaign/process orphaned recovery & duplicate retry prevention", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("@/lib/auth/session");
    vi.doUnmock("@/lib/config/single-company");
    vi.doUnmock("@/lib/supabase/admin");
    vi.doUnmock("@/lib/agents/campaign-progress");
    vi.doUnmock("@/lib/agents/run-steps");
    vi.doUnmock("@/lib/agents/run-processor");
    vi.doUnmock("@/lib/phase3-uat/controlled");
    vi.resetModules();
  });

  it("reconciles an orphaned ideation run without calling Claude when authorizeIdeationRetry is false", async () => {
    const advanceRun = vi.fn();
    const reconcileOrphanedRunStep = vi
      .fn()
      .mockResolvedValue({ stepUpdated: true, runUpdated: true });

    const orphanedProgress = buildCampaignProgressView({
      run: {
        id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
        week_start: "2099-12-20",
        status: "pending",
        created_at: "2026-12-10T13:11:34.177Z",
        updated_at: "2026-12-10T13:22:30.312Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        makeStep({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-10T13:12:44.322Z",
        }),
        makeStep({
          step_name: "ideation",
          status: "running",
          attempt_count: 2,
          started_at: "2026-12-10T13:21:47.176Z",
        }),
      ],
      ideaCount: 0,
      nowMs: Date.parse("2026-12-10T13:28:00.000Z"),
    });

    vi.doMock("@/lib/auth/session", () => ({
      requireOperatorSession: vi
        .fn()
        .mockResolvedValue({ ok: true, user: { id: "u1", role: "admin" } }),
    }));
    vi.doMock("@/lib/config/single-company", () => ({
      getSingleCompanyId: () => "company-1",
    }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
                  company_id: "company-1",
                  status: "pending",
                  trend_brief: { angles: [] },
                  locked_at: null,
                  locked_by: null,
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    }));
    vi.doMock("@/lib/agents/campaign-progress", () => ({
      loadCampaignProgress: vi.fn().mockResolvedValue(orphanedProgress),
    }));
    vi.doMock("@/lib/agents/run-steps", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/agents/run-steps")>();
      return {
        ...actual,
        getStepStatus: vi.fn().mockResolvedValue(
          makeStep({ step_name: "ideation", status: "running", attempt_count: 2 })
        ),
        reconcileOrphanedRunStep,
      };
    });
    vi.doMock("@/lib/agents/run-processor", () => ({ advanceRun }));

    const { POST } = await import(
      "@/app/api/admin/clients/[slug]/campaign/process/route"
    );
    const response = await POST(
      new Request("http://localhost:3000/api/admin/clients/tropical-battery/campaign/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
          authorizeIdeationRetry: false,
        }),
      })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.advanced).toBe(false);
    expect(body.data.requiresAuthorization).toBe(true);
    expect(reconcileOrphanedRunStep).toHaveBeenCalledTimes(1);
    expect(advanceRun).not.toHaveBeenCalled();
  });

  it("blocks duplicate concurrent authorizeIdeationRetry requests via atomic status reopen", async () => {
    const advanceRun = vi.fn();
    const failedProgress = buildCampaignProgressView({
      run: {
        id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
        week_start: "2099-12-20",
        status: "failed",
        created_at: "2026-12-10T13:11:34.177Z",
        updated_at: "2026-12-10T13:22:30.312Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        makeStep({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-10T13:12:44.322Z",
        }),
        makeStep({
          step_name: "ideation",
          status: "failed",
          attempt_count: 2,
          completed_at: "2026-12-10T13:22:30.312Z",
        }),
      ],
      ideaCount: 0,
    });

    vi.doMock("@/lib/auth/session", () => ({
      requireOperatorSession: vi
        .fn()
        .mockResolvedValue({ ok: true, user: { id: "u1", role: "admin" } }),
    }));
    vi.doMock("@/lib/config/single-company", () => ({
      getSingleCompanyId: () => "company-1",
    }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
                  company_id: "company-1",
                  status: "failed",
                  trend_brief: { angles: [] },
                  locked_at: null,
                  locked_by: null,
                },
                error: null,
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  maybeSingle: vi.fn().mockResolvedValue({
                    // Simulates second concurrent click losing the atomic reopen race
                    data: null,
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    }));
    vi.doMock("@/lib/agents/campaign-progress", () => ({
      loadCampaignProgress: vi.fn().mockResolvedValue(failedProgress),
    }));
    vi.doMock("@/lib/agents/run-processor", () => ({ advanceRun }));
    vi.doMock("@/lib/phase3-uat/controlled", () => ({
      isPhase3ControlledUatEnabled: () => false,
    }));

    const { POST } = await import(
      "@/app/api/admin/clients/[slug]/campaign/process/route"
    );
    const response = await POST(
      new Request("http://localhost:3000/api/admin/clients/tropical-battery/campaign/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: "3c371142-7f02-47ec-b1cb-1f9356289ff9",
          authorizeIdeationRetry: true,
        }),
      })
    );

    expect(response.status).toBe(409);
    expect(advanceRun).not.toHaveBeenCalled();
  });
});

describe("existing UAT expenditure ceilings remain enforced", () => {
  it("keeps Final UAT Claude ceiling at $2.00 and Kie.ai per-video standard budget at 64 credits", async () => {
    const prevWeek = process.env.PHASE3_UAT_WEEK_START;
    process.env.PHASE3_UAT_WEEK_START = "2099-12-20";
    try {
      const {
        FINAL_UAT_CLAUDE_USD_CEILING,
        FINAL_UAT_WEEK_START,
        getActiveControlledUatClaudeCeilingUsd,
      } = await import("@/lib/phase3-uat/controlled");
      const { KIE_STANDARD_BUDGET_CREDITS } = await import(
        "@/lib/video/cinematic/types"
      );

      expect(FINAL_UAT_CLAUDE_USD_CEILING).toBe(2);
      expect(getActiveControlledUatClaudeCeilingUsd()).toBe(2);
      expect(FINAL_UAT_WEEK_START).toBe("2099-12-20");
      expect(KIE_STANDARD_BUDGET_CREDITS).toBe(64);
    } finally {
      if (prevWeek === undefined) delete process.env.PHASE3_UAT_WEEK_START;
      else process.env.PHASE3_UAT_WEEK_START = prevWeek;
    }
  });
});
