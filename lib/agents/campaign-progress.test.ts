import { describe, expect, it } from "vitest";

import {
  buildCampaignProgressView,
  userFacingCampaignError,
} from "@/lib/agents/campaign-progress";
import {
  computeIdeationMaxTokens,
  IDEATION_BASE_MAX_TOKENS,
  IDEATION_MAX_TOKENS_CAP,
} from "@/lib/agents/copywriter";
import type { RunStep } from "@/lib/supabase/types";

function step(
  overrides: Partial<RunStep> & Pick<RunStep, "step_name" | "status">
): RunStep {
  return {
    id: overrides.id ?? `${overrides.step_name}-${overrides.status}`,
    run_id: "run-1",
    step_name: overrides.step_name,
    status: overrides.status,
    attempt_count: overrides.attempt_count ?? 1,
    input_json: null,
    output_json: null,
    error_message: overrides.error_message ?? null,
    started_at: overrides.started_at ?? "2026-12-08T22:05:38.000Z",
    completed_at: overrides.completed_at ?? null,
    created_at: "2026-12-08T22:05:38.000Z",
  } as RunStep;
}

describe("buildCampaignProgressView", () => {
  it("marks needsProcessing after trend succeeds and before ideation", () => {
    const view = buildCampaignProgressView({
      run: {
        id: "run-1",
        week_start: "2099-12-06",
        status: "pending",
        created_at: "2026-12-08T22:05:37.000Z",
        updated_at: "2026-12-08T22:06:39.000Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-08T22:06:39.000Z",
        }),
      ],
      ideaCount: 0,
      nowMs: Date.parse("2026-12-08T22:07:00.000Z"),
    });

    expect(view.needsProcessing).toBe(true);
    expect(view.terminal).toBe(false);
    expect(view.stages[0].status).toBe("completed");
    expect(view.stages[1].status).toBe("pending");
    expect(view.stages.map((s) => s.key)).toEqual([
      "research",
      "ideation",
      "validation",
      "ideas_ready",
    ]);
  });

  it("keeps later stages pending on ideation failure and offers retry", () => {
    const view = buildCampaignProgressView({
      run: {
        id: "cc95ddba-019f-421d-b761-e9590f81176e",
        week_start: "2099-12-06",
        status: "failed",
        created_at: "2026-12-08T22:05:37.000Z",
        updated_at: "2026-12-08T22:07:26.000Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-08T22:06:39.000Z",
        }),
        step({
          step_name: "ideation",
          status: "failed",
          attempt_count: 1,
          error_message:
            "Failed to parse structured JSON from model output",
          completed_at: "2026-12-08T22:07:26.000Z",
        }),
      ],
      ideaCount: 0,
    });

    expect(view.terminal).toBe(true);
    expect(view.canAuthorizeIdeationRetry).toBe(true);
    expect(view.stages[0].status).toBe("completed");
    expect(view.stages[1].status).toBe("failed");
    expect(view.stages[2].status).toBe("pending");
    expect(view.stages[3].status).toBe("pending");
    expect(view.userMessage).not.toMatch(/Unexpected token/);
    expect(view.technicalDetail).toContain("parse structured JSON");
  });

  it("shows resuming client state without marking later stages failed", () => {
    const view = buildCampaignProgressView({
      run: {
        id: "run-1",
        week_start: "2099-12-06",
        status: "failed",
        created_at: "2026-12-08T22:05:37.000Z",
        updated_at: "2026-12-08T22:10:00.000Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-08T22:06:39.000Z",
        }),
        step({
          step_name: "ideation",
          status: "failed",
          error_message: "parse failed",
          completed_at: "2026-12-08T22:07:26.000Z",
        }),
      ],
      ideaCount: 0,
      clientResuming: true,
      nowMs: Date.parse("2026-12-08T22:10:05.000Z"),
    });

    expect(view.stages[0].status).toBe("completed");
    expect(view.stages[1].status).toBe("active");
    expect(view.stages[2].status).toBe("pending");
    expect(view.userMessage).toMatch(/Retry accepted/i);
  });

  it("reports completion with format breakdown", () => {
    const view = buildCampaignProgressView({
      run: {
        id: "run-1",
        week_start: "2099-12-06",
        status: "gate1_pending",
        created_at: "2026-12-08T22:05:37.000Z",
        updated_at: "2026-12-08T22:12:00.000Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "succeeded",
          completed_at: "2026-12-08T22:06:39.000Z",
        }),
        step({
          step_name: "ideation",
          status: "succeeded",
          attempt_count: 2,
          completed_at: "2026-12-08T22:12:00.000Z",
        }),
      ],
      ideaCount: 7,
      formatBreakdown: { image: 3, carousel: 2, video: 2, total: 7 },
    });

    expect(view.terminal).toBe(true);
    expect(view.stages.every((s) => s.status === "completed")).toBe(true);
    expect(view.formatBreakdown).toEqual({
      image: 3,
      carousel: 2,
      video: 2,
      total: 7,
    });
    expect(view.health).toBe("complete");
  });

  it("suppresses needsProcessing while trend_research holds a fresh lock so browser polls stay read-only", () => {
    const now = new Date("2026-12-10T23:20:00.000Z").getTime();
    const view = buildCampaignProgressView({
      run: {
        id: "2ccd6732-c931-4582-bdd0-49663a7c0b07",
        week_start: "2026-12-07",
        status: "pending",
        created_at: "2026-12-10T23:19:24.000Z",
        updated_at: "2026-12-10T23:19:25.000Z",
        locked_at: "2026-12-10T23:19:25.000Z",
        locked_by: "iad1-worker",
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "running",
          started_at: "2026-12-10T23:19:25.000Z",
        }),
      ],
      ideaCount: 0,
      nowMs: now,
    });

    expect(view.terminal).toBe(false);
    expect(view.needsProcessing).toBe(false);
    expect(view.canAuthorizeResearchRetry).toBe(false);
    expect(view.stages[0].status).toBe("active");
  });

  it("offers canAuthorizeResearchRetry when trend_research fails and disables ideation retry", () => {
    const view = buildCampaignProgressView({
      run: {
        id: "2ccd6732-c931-4582-bdd0-49663a7c0b07",
        week_start: "2026-12-07",
        status: "failed",
        created_at: "2026-12-10T23:19:24.000Z",
        updated_at: "2026-12-10T23:28:43.000Z",
        locked_at: null,
        locked_by: null,
      },
      steps: [
        step({
          step_name: "trend_research",
          status: "failed",
          started_at: "2026-12-10T23:19:25.000Z",
          completed_at: "2026-12-10T23:28:43.000Z",
          error_message:
            "Interrupted during trend_research: Vercel 60s runtime timeout (HTTP 504)",
        }),
      ],
      ideaCount: 0,
    });

    expect(view.terminal).toBe(true);
    expect(view.needsProcessing).toBe(false);
    expect(view.canAuthorizeResearchRetry).toBe(true);
    expect(view.canAuthorizeIdeationRetry).toBe(false);
  });
});

describe("userFacingCampaignError", () => {
  it("softens JSON parse failures", () => {
    expect(
      userFacingCampaignError(
        "Failed to parse structured JSON from model output (Unexpected token '`')"
      )
    ).toMatch(/unreadable response/i);
  });

  it("softens stop_reason=max_tokens truncation errors", () => {
    expect(
      userFacingCampaignError(
        "Model JSON appears truncated (stop_reason=max_tokens at 8192/8192 output tokens); refusing incomplete marketing data."
      )
    ).toMatch(/cut off before finishing/i);
  });
});

describe("computeIdeationMaxTokens", () => {
  it("provides sufficient bounded output headroom for 7 concepts and overstock extras", () => {
    expect(computeIdeationMaxTokens(7)).toBe(IDEATION_BASE_MAX_TOKENS);
    expect(computeIdeationMaxTokens(8)).toBe(7168);
    expect(computeIdeationMaxTokens(9)).toBe(IDEATION_MAX_TOKENS_CAP);
    expect(computeIdeationMaxTokens(10)).toBe(IDEATION_MAX_TOKENS_CAP);
    // Never falls back to legacy 2000/3000 limits or exceeds hard cap.
    expect(computeIdeationMaxTokens(7)).toBeGreaterThanOrEqual(6144);
    expect(computeIdeationMaxTokens(20)).toBe(IDEATION_MAX_TOKENS_CAP);
  });
});
