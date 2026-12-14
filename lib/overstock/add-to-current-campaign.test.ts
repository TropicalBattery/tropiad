import { describe, expect, it, vi } from "vitest";

import {
  ADD_TO_CURRENT_STALE_CLAIM_MS,
  executeAddToCurrentCampaign,
  type AddToCurrentDeps,
  type AddToCurrentPost,
  type AddToCurrentSelectionRow,
} from "@/lib/overstock/add-to-current-campaign";
import type { OverstockPolicyConfig } from "@/lib/overstock/config";

const basePolicy: OverstockPolicyConfig = {
  maxWeeklyOverstockConcepts: 3,
  recommendationValidityDays: 7,
  repeatCooldownDays: 14,
  inventoryMaxStaleHours: 48,
  staleClaimMinutes: 15,
};

const validTrendBrief = {
  generated_at: "2026-12-08T12:00:00Z",
  industry: "Automotive",
  raw_text: "Holiday driving season in Jamaica",
  fallback_used: false,
  angles: [{ title: "Holiday travel", summary: "Road trips", hook: "Ready" }],
};

function createHarness(initial?: {
  posts?: AddToCurrentPost[];
  selections?: AddToCurrentSelectionRow[];
  generateDelayMs?: number;
  generateShouldFail?: boolean;
}) {
  const posts: AddToCurrentPost[] = [...(initial?.posts ?? [])];
  const selections: AddToCurrentSelectionRow[] = [
    ...(initial?.selections ?? []),
  ];
  let seq = 1;
  const generateSpy = vi.fn(async ({ slot }) => {
    if (initial?.generateDelayMs) {
      await new Promise((r) => setTimeout(r, initial.generateDelayMs));
    }
    if (initial?.generateShouldFail) {
      throw new Error("Simulated Claude provider outage");
    }
    return {
      postRow: {
        id: `post-new-${seq++}`,
        overstock_sku: slot.sku,
        overstock_selection_id: slot.selectionId,
        gate1_status: "pending",
        gate2_status: "pending",
        pipeline_stage: "ideation",
      },
      featuredProductId: null,
      hasConfirmedPhoto: false,
    };
  });

  const deps: AddToCurrentDeps = {
    companyId: "company-1",
    operatorEmail: "ops@tropicalbattery.com",
    policy: basePolicy,
    now: () => new Date("2026-12-11T12:00:00Z"),
    findCurrentActiveRun: async () => ({
      id: "run-current",
      week_start: "2026-12-07",
      status: "gate1_pending",
      trend_brief: validTrendBrief,
    }),
    listRunPosts: async () => [...posts],
    getSelectionById: async (id) =>
      selections.find((s) => s.id === id) ?? null,
    listActiveClaimsForRun: async (runId) =>
      selections.filter(
        (s) => s.status === "claimed" && s.claimed_by_run_id === runId
      ),
    loadDuplicateInputs: async () => ({
      selections: selections.map((s) => ({
        id: s.id,
        skus: s.skus,
        status: s.status,
        source_type: s.source_type ?? "manual_queue",
        created_at: s.created_at ?? "2026-12-10T12:00:00Z",
        expires_at: null,
        is_uat: false,
        claimed_by_run_id: s.claimed_by_run_id ?? null,
        consumed_by_run_id: s.consumed_by_run_id ?? null,
      })),
      posts: [],
    }),
    loadLiveInventory: async (sku) => ({
      sku,
      productName: `Product ${sku}`,
      isActive: true,
      isDiscontinued: false,
      quantityAvailable: 40,
      stockPosition: 40,
      monthsOfCover: 14,
      overstockEligible: true,
      sellingPrice: 12000,
      landedCostLocal: 6000,
      // Keep the fixture inside the production 48-hour freshness window.
      lastSyncAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    }),
    atomicClaimExistingSelection: async ({ selectionId, runId, claimedAt }) => {
      const row = selections.find((s) => s.id === selectionId);
      if (!row || row.status !== "queued") return false;
      row.status = "claimed";
      row.claimed_by_run_id = runId;
      row.claimed_at = claimedAt;
      return true;
    },
    createEphemeralClaimedSelection: async (params) => {
      const id = `sel-ephemeral-${seq++}`;
      selections.push({
        id,
        skus: [params.sku],
        status: "claimed",
        source_type: "manual_queue",
        claimed_by_run_id: params.runId,
        claimed_at: params.claimedAt,
        inventory_snapshot: {
          ...(params.inventorySnapshot ?? {}),
          __ephemeral_add_to_current: true,
        },
        created_at: params.claimedAt,
      });
      return { id };
    },
    releaseClaimToQueued: async (selectionId) => {
      const row = selections.find((s) => s.id === selectionId);
      if (row) {
        row.status = "queued";
        row.claimed_by_run_id = null;
        row.claimed_at = null;
      }
    },
    cancelEphemeralClaim: async (selectionId) => {
      const row = selections.find((s) => s.id === selectionId);
      if (row) {
        row.status = "cancelled";
        row.claimed_by_run_id = null;
        row.claimed_at = null;
      }
    },
    generateSingleConcept: generateSpy,
    insertPost: async (postRow) => {
      const post = postRow as AddToCurrentPost;
      posts.push(post);
      return post;
    },
    markSelectionConsumed: async ({ selectionId, runId }) => {
      const row = selections.find((s) => s.id === selectionId);
      if (row) {
        row.status = "consumed";
        row.consumed_by_run_id = runId;
        row.claimed_by_run_id = null;
        row.claimed_at = null;
      }
    },
  };

  return { deps, posts, selections, generateSpy };
}

describe("executeAddToCurrentCampaign — idempotency, concurrency & failure recovery", () => {
  it("blocks unconfirmed calls before any provider call", async () => {
    const { deps, generateSpy } = createHarness();
    const res = await executeAddToCurrentCampaign(
      { confirmed: false, sku: "96V-LP12-4.5" },
      deps
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.httpStatus).toBe(400);
      expect(res.meta?.code).toBe("confirmation_required");
    }
    expect(generateSpy).not.toHaveBeenCalled();
  });

  it("prevents duplicate generation on concurrent double-clicks for the same SKU", async () => {
    const { deps, posts, generateSpy } = createHarness({ generateDelayMs: 30 });

    const [r1, r2] = await Promise.all([
      executeAddToCurrentCampaign({ confirmed: true, sku: "96V-LP12-4.5" }, deps),
      executeAddToCurrentCampaign({ confirmed: true, sku: "96V-LP12-4.5" }, deps),
    ]);

    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(posts).toHaveLength(1);
    const successes = [r1, r2].filter((r) => r.ok);
    const conflicts = [r1, r2].filter((r) => !r.ok);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    if (!conflicts[0].ok) {
      expect(conflicts[0].httpStatus).toBe(409);
      expect(conflicts[0].meta?.code).toBe("duplicate_sku");
    }
  });

  it("handles idempotent replay of an already-consumed selectionId without re-calling Claude", async () => {
    const { deps, generateSpy } = createHarness({
      posts: [
        {
          id: "post-existing",
          overstock_sku: "96V-LP12-4.5",
          overstock_selection_id: "sel-queued-1",
          gate1_status: "pending",
          gate2_status: "pending",
          pipeline_stage: "ideation",
        },
      ],
      selections: [
        {
          id: "sel-queued-1",
          skus: ["96V-LP12-4.5"],
          status: "consumed",
          consumed_by_run_id: "run-current",
        },
      ],
    });

    const res = await executeAddToCurrentCampaign(
      { confirmed: true, selectionId: "sel-queued-1" },
      deps
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.httpStatus).toBe(200);
      expect(res.data.idempotent).toBe(true);
      expect(res.data.post.id).toBe("post-existing");
    }
    expect(generateSpy).not.toHaveBeenCalled();
  });

  it("enforces weekly cap strictly even under concurrent additions of distinct SKUs", async () => {
    const { deps, posts, generateSpy } = createHarness({
      posts: [
        { id: "p-1", overstock_sku: "SKU-1", gate1_status: "pending", gate2_status: "pending", pipeline_stage: "ideation" },
        { id: "p-2", overstock_sku: "SKU-2", gate1_status: "pending", gate2_status: "pending", pipeline_stage: "ideation" },
      ],
      generateDelayMs: 20,
    });

    const [r1, r2] = await Promise.all([
      executeAddToCurrentCampaign({ confirmed: true, sku: "SKU-3" }, deps),
      executeAddToCurrentCampaign({ confirmed: true, sku: "SKU-4" }, deps),
    ]);

    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(posts).toHaveLength(3);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.httpStatus).toBe(409);
      expect(r2.meta?.code).toBe("weekly_limit_reached");
    }
  });

  it("recovers cleanly on provider failure: releases pre-existing queued selection back to queued and cancels ephemeral claim", async () => {
    const h1 = createHarness({
      selections: [
        {
          id: "sel-q",
          skus: ["96V-LP12-4.5"],
          status: "queued",
          source_type: "manual_queue",
        },
      ],
      generateShouldFail: true,
    });
    const r1 = await executeAddToCurrentCampaign(
      { confirmed: true, selectionId: "sel-q" },
      h1.deps
    );
    expect(r1.ok).toBe(false);
    expect(h1.selections[0].status).toBe("queued");
    expect(h1.selections[0].claimed_by_run_id).toBeNull();

    const h2 = createHarness({ generateShouldFail: true });
    const r2 = await executeAddToCurrentCampaign(
      { confirmed: true, sku: "AC-405" },
      h2.deps
    );
    expect(r2.ok).toBe(false);
    // Ephemeral claim is cancelled, never left as queued or stuck claimed
    expect(h2.selections).toHaveLength(1);
    expect(h2.selections[0].status).toBe("cancelled");
  });

  it("sweeps stale claims (>10 min old) before evaluating capacity", async () => {
    const staleAt = new Date(
      new Date("2026-12-11T12:00:00Z").getTime() -
        ADD_TO_CURRENT_STALE_CLAIM_MS -
        60_000
    ).toISOString();

    const { deps, selections, generateSpy } = createHarness({
      selections: [
        {
          id: "sel-stale",
          skus: ["AC-405"],
          status: "claimed",
          source_type: "manual_queue",
          claimed_by_run_id: "run-current",
          claimed_at: staleAt,
          inventory_snapshot: { __ephemeral_add_to_current: true },
        },
      ],
    });

    const res = await executeAddToCurrentCampaign(
      { confirmed: true, sku: "AC-405" },
      deps
    );
    expect(res.ok).toBe(true);
    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(selections.find((s) => s.id === "sel-stale")?.status).toBe("cancelled");
  });
});
