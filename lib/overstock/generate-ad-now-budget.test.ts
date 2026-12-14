import { describe, expect, it, vi } from "vitest";

import { estimateClaudeCost } from "@/lib/agents/cost-tracking";
import {
  claudeCallUpperBoundUsd,
  createStandaloneBudgetController,
  emptyStandaloneBudgetLedger,
  StandaloneBudgetExceededError,
  withStandalonePaidClaudeCall,
  type StandaloneBudgetLedger,
  type StandaloneBudgetStore,
} from "@/lib/overstock/generate-ad-now-budget";

function memoryStore(initial?: StandaloneBudgetLedger): StandaloneBudgetStore & {
  ledger: StandaloneBudgetLedger;
} {
  const state = {
    ledger: initial ?? emptyStandaloneBudgetLedger(0.1),
  };
  return {
    get ledger() {
      return state.ledger;
    },
    load: async () => state.ledger,
    save: async (ledger, expectedVersion) => {
      if (state.ledger.version !== expectedVersion) return false;
      state.ledger = ledger;
      return true;
    },
  };
}

describe("Generate Ad Now expenditure safeguard", () => {
  it("uses a conservative upper bound from input tokens, max output tokens, and model pricing", () => {
    const upper = claudeCallUpperBoundUsd(1200, 1800);
    expect(upper).toBe(Number(estimateClaudeCost(1200, 1800).toFixed(6)));
    expect(upper).toBeGreaterThan(estimateClaudeCost(1200, 200));
  });

  it("refuses a paid call when the remaining budget cannot cover the upper bound", async () => {
    const store = memoryStore({
      ...emptyStandaloneBudgetLedger(0.1),
      incurredUsd: 0.08,
    });
    const budget = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });
    const provider = vi.fn(async () => ({
      usage: { input_tokens: 100, output_tokens: 20 },
    }));

    await expect(
      withStandalonePaidClaudeCall({
        budget,
        step: "caption",
        inputTokens: 4000,
        maxOutputTokens: 1000,
        call: provider,
        actualCostUsd: (result) =>
          estimateClaudeCost(
            result.usage.input_tokens,
            result.usage.output_tokens
          ),
      })
    ).rejects.toBeInstanceOf(StandaloneBudgetExceededError);

    expect(provider).not.toHaveBeenCalled();
    expect(store.ledger.incurredUsd).toBe(0.08);
  });

  it("includes previously incurred expenditure when authorizing a retry stage", async () => {
    const store = memoryStore({
      ...emptyStandaloneBudgetLedger(0.1),
      incurredUsd: 0.04,
      entries: [
        {
          step: "concept",
          kind: "actual",
          usd: 0.04,
          inputTokens: 2000,
          maxOutputTokens: 1800,
          at: "2026-12-14T18:00:00.000Z",
        },
      ],
    });
    const budget = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });

    const reservation = await budget.authorize({
      step: "visual_prompt",
      inputTokens: 800,
      maxOutputTokens: 512,
    });
    expect(reservation.upperBoundUsd).toBe(claudeCallUpperBoundUsd(800, 512));
    expect(store.ledger.incurredUsd).toBe(0.04);
    expect(store.ledger.reservedUsd).toBe(reservation.upperBoundUsd);

    await budget.settleActual(reservation, 0.006);
    expect(store.ledger.incurredUsd).toBeCloseTo(0.046, 6);
    expect(store.ledger.entries).toHaveLength(2);
  });

  it("charges the conservative upper bound when a provider request times out", async () => {
    const store = memoryStore();
    const budget = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });
    const upper = claudeCallUpperBoundUsd(1500, 1800);

    await expect(
      withStandalonePaidClaudeCall({
        budget,
        step: "concept",
        inputTokens: 1500,
        maxOutputTokens: 1800,
        call: async () => {
          throw new Error("Request timed out");
        },
        actualCostUsd: () => 0.01,
      })
    ).rejects.toThrow(/timed out/i);

    expect(store.ledger.incurredUsd).toBe(upper);
    expect(store.ledger.entries[0]?.kind).toBe("uncertain");
    expect(store.ledger.openReservation).toBeNull();
  });

  it("prevents a concurrent request from authorizing another paid call", async () => {
    const store = memoryStore();
    const first = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });
    const second = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });

    await first.authorize({
      step: "concept",
      inputTokens: 1000,
      maxOutputTokens: 1800,
    });

    await expect(
      second.authorize({
        step: "caption",
        inputTokens: 500,
        maxOutputTokens: 1000,
      })
    ).rejects.toThrow(/already has a paid provider call in progress/i);
  });

  it("records actual provider cost after a successful mocked response", async () => {
    const store = memoryStore();
    const budget = createStandaloneBudgetController({
      store,
      ceilingUsd: 0.1,
    });

    const result = await withStandalonePaidClaudeCall({
      budget,
      step: "caption",
      inputTokens: 900,
      maxOutputTokens: 1000,
      call: async () => ({
        usage: { input_tokens: 900, output_tokens: 180 },
        caption: "Ready when you are.",
      }),
      actualCostUsd: (response) =>
        estimateClaudeCost(
          response.usage.input_tokens,
          response.usage.output_tokens
        ),
    });

    expect(result.caption).toBe("Ready when you are.");
    expect(store.ledger.incurredUsd).toBe(
      Number(estimateClaudeCost(900, 180).toFixed(6))
    );
    expect(store.ledger.reservedUsd).toBe(0);
  });
});
