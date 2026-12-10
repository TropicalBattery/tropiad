import { describe, expect, it } from "vitest";

import {
  DEFAULT_OVERSTOCK_POLICY,
  OVERSTOCK_SOURCE_TYPE_UAT_QUEUE,
} from "@/lib/overstock/config";
import { evaluateSkuDuplicateStatus } from "@/lib/overstock/duplicates";
import {
  buildQueueReconciliationReport,
  planOverstockQueueBatch,
  type QueueSelectionRecord,
} from "@/lib/overstock/queue";
import {
  evaluateMarketingReadiness,
  isInventorySyncStale,
} from "@/lib/overstock/readiness";
import {
  scoreOverstockCandidates,
  type ScoringCandidate,
} from "@/lib/overstock/score";

function makeSelection(
  overrides: Partial<QueueSelectionRecord> & { id: string; skus: string[] }
): QueueSelectionRecord {
  return {
    id: overrides.id,
    company_id: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
    skus: overrides.skus,
    post_count: overrides.post_count ?? 1,
    status: overrides.status ?? "queued",
    source_type: overrides.source_type ?? "manual_queue",
    created_at: overrides.created_at ?? "2026-12-08T10:00:00.000Z",
    created_by_email: overrides.created_by_email ?? "ops@tropicalbattery.com",
    source_recommendation_id: overrides.source_recommendation_id ?? null,
    campaign_strategy: overrides.campaign_strategy ?? null,
    inventory_snapshot: overrides.inventory_snapshot ?? null,
    opportunity_score: overrides.opportunity_score ?? null,
    priority: overrides.priority ?? 100,
    expires_at: overrides.expires_at ?? null,
    claimed_by_run_id: overrides.claimed_by_run_id ?? null,
    claimed_at: overrides.claimed_at ?? null,
    claim_token: overrides.claim_token ?? null,
    claimed_skus: overrides.claimed_skus ?? [],
    claimed_post_count: overrides.claimed_post_count ?? 0,
    consumed_skus: overrides.consumed_skus ?? [],
    consumed_post_count: overrides.consumed_post_count ?? 0,
    promotion_id: overrides.promotion_id ?? null,
    is_uat: overrides.is_uat ?? false,
  };
}

describe("Deterministic Overstock Scoring (35/30/20/15 preserved)", () => {
  it("preserves deterministic 35/30/20/15 weights and ignores photo availability", () => {
    const candidates: ScoringCandidate[] = [
      {
        sku: "SKU-HIGH",
        product_name: "High Excess Battery",
        category: "Automotive",
        quantity_available: 400,
        stock_position: 500,
        months_of_cover: 18,
        excess_units: 350,
        excess_value_local: 5_000_000,
        annual_demand_units: 300,
        avg_monthly_last_3m: 25,
        units_sold_last_30d: 30,
      },
      {
        sku: "SKU-LOW",
        product_name: "Lower Excess Battery",
        category: "Automotive",
        quantity_available: 60,
        stock_position: 60,
        months_of_cover: 8,
        excess_units: 20,
        excess_value_local: 200_000,
        annual_demand_units: 36,
        avg_monthly_last_3m: 3,
        units_sold_last_30d: 3,
      },
    ];

    const scored = scoreOverstockCandidates(candidates);
    expect(scored).toHaveLength(2);
    expect(scored[0].sku).toBe("SKU-HIGH");
    expect(scored[0].rank).toBe(1);
    expect(scored[0].opportunity_score).toBe(100);

    const b = scored[1].score_breakdown;
    const expectedWeighted = Math.round(
      100 *
        (b.excess_value * 0.35 +
          b.velocity * 0.3 +
          b.months_of_cover * 0.2 +
          b.excess_units * 0.15)
    );
    expect(scored[1].opportunity_score).toBe(expectedWeighted);
  });
});

describe("Marketing Readiness Classification (8 states + local vs incoming stock)", () => {
  const freshSync = "2026-12-09T05:00:00.000Z";
  const now = new Date("2026-12-09T12:00:00.000Z");

  it("classifies ready_for_marketing when all signals pass", () => {
    const res = evaluateMarketingReadiness({
      sku: "96MP810L",
      productName: "ECONO 12V Battery",
      quantityAvailable: 531,
      stockPosition: 531,
      monthsOfCover: 7.3,
      overstockEligible: true,
      lastSyncAt: freshSync,
      hasConfirmedPhoto: true,
      now,
    });
    expect(res.state).toBe("ready_for_marketing");
    expect(res.canQueueImmediately).toBe(true);
    expect(res.incomingStockOnly).toBe(false);
  });

  it("classifies product_photograph_required without altering deterministic score", () => {
    const res = evaluateMarketingReadiness({
      sku: "96MP810L",
      productName: "ECONO 12V Battery",
      quantityAvailable: 531,
      stockPosition: 531,
      monthsOfCover: 7.3,
      overstockEligible: true,
      lastSyncAt: freshSync,
      hasConfirmedPhoto: false,
      hasUnconfirmedPhotoCandidate: true,
      now,
    });
    expect(res.state).toBe("product_photograph_required");
    expect(res.canUseNonProductCreative).toBe(true);
  });

  it("refuses to advertise incoming-only stock without an approved preorder promotion", () => {
    const blocked = evaluateMarketingReadiness({
      sku: "96M-INCOMING",
      productName: "Incoming Stock Battery",
      quantityAvailable: 0,
      stockPosition: 350, // in transit / bond / port
      monthsOfCover: 14,
      overstockEligible: true,
      lastSyncAt: freshSync,
      hasConfirmedPhoto: true,
      hasApprovedPreorderPromotion: false,
      now,
    });
    expect(blocked.state).toBe("inventory_unavailable");
    expect(blocked.incomingStockOnly).toBe(true);
    expect(blocked.canQueueImmediately).toBe(false);

    const preorderAllowed = evaluateMarketingReadiness({
      sku: "96M-INCOMING",
      productName: "Incoming Stock Battery",
      quantityAvailable: 0,
      stockPosition: 350,
      monthsOfCover: 14,
      overstockEligible: true,
      lastSyncAt: freshSync,
      hasConfirmedPhoto: true,
      hasApprovedPreorderPromotion: true,
      now,
    });
    expect(preorderAllowed.state).toBe("ready_for_marketing");
  });

  it("covers inventory_data_stale, already_queued, active_campaign_exists, recommendation_expired, and requires_operator_review", () => {
    expect(
      isInventorySyncStale("2026-12-06T05:00:00.000Z", 36, now).stale
    ).toBe(true);

    expect(
      evaluateMarketingReadiness({
        sku: "SKU-1",
        productName: "Test Product",
        quantityAvailable: 50,
        monthsOfCover: 9,
        overstockEligible: true,
        lastSyncAt: "2026-12-06T05:00:00.000Z",
        hasConfirmedPhoto: true,
        now,
      }).state
    ).toBe("inventory_data_stale");

    expect(
      evaluateMarketingReadiness({
        sku: "SKU-1",
        productName: "Test Product",
        quantityAvailable: 50,
        monthsOfCover: 9,
        overstockEligible: true,
        lastSyncAt: freshSync,
        hasConfirmedPhoto: true,
        isAlreadyQueued: true,
        now,
      }).state
    ).toBe("already_queued");

    expect(
      evaluateMarketingReadiness({
        sku: "SKU-1",
        productName: "Test Product",
        quantityAvailable: 50,
        monthsOfCover: 9,
        overstockEligible: true,
        lastSyncAt: freshSync,
        hasConfirmedPhoto: true,
        hasActiveCampaign: true,
        now,
      }).state
    ).toBe("active_campaign_exists");

    expect(
      evaluateMarketingReadiness({
        sku: "SKU-1",
        productName: "Test Product",
        quantityAvailable: 50,
        monthsOfCover: 9,
        overstockEligible: true,
        lastSyncAt: freshSync,
        hasConfirmedPhoto: true,
        recommendationCreatedAt: "2026-11-20T05:00:00.000Z",
        recommendationValidityDays: 7,
        now,
      }).state
    ).toBe("recommendation_expired");

    expect(
      evaluateMarketingReadiness({
        sku: "SKU-1",
        productName: "Test Product",
        quantityAvailable: 50,
        monthsOfCover: 9,
        overstockEligible: true,
        lastSyncAt: freshSync,
        hasConfirmedPhoto: true,
        hasPromotionConflict: true,
        now,
      }).state
    ).toBe("requires_operator_review");
  });
});

describe("Overstock Queue Deduplication, Multi-Selection, Priority, Cap=3, Carry-Forward & UAT Isolation", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");

  it("reconciles the 5 production rows including 3 duplicates of FRZ-TBF-24X300ML-D3 without silently ignoring older items", () => {
    const prodQueue: QueueSelectionRecord[] = [
      makeSelection({
        id: "sel-frz-1",
        skus: ["FRZ-TBF-24X300ML-D3"],
        created_at: "2026-12-04T10:00:00.000Z",
      }),
      makeSelection({
        id: "sel-frz-2",
        skus: ["FRZ-TBF-24X300ML-D3"],
        created_at: "2026-12-05T10:00:00.000Z",
      }),
      makeSelection({
        id: "sel-frz-3",
        skus: ["FRZ-TBF-24X300ML-D3"],
        created_at: "2026-12-06T10:00:00.000Z",
      }),
      makeSelection({
        id: "sel-aw",
        skus: ["AW-075"],
        created_at: "2026-12-07T10:00:00.000Z",
      }),
      makeSelection({
        id: "sel-96m",
        skus: ["96MPL800L"],
        created_at: "2026-12-08T10:00:00.000Z",
      }),
    ];

    const recon = buildQueueReconciliationReport(prodQueue, { now });
    expect(recon).toHaveLength(5);
    const dupRows = recon.filter(
      (r) => r.recommendedAction === "supersede_duplicate"
    );
    expect(dupRows).toHaveLength(2);
    expect(dupRows.every((r) => r.duplicateOfId === "sel-frz-3")).toBe(true);

    const batch = planOverstockQueueBatch(prodQueue, {
      maxWeeklyPosts: DEFAULT_OVERSTOCK_POLICY.maxWeeklyOverstockConcepts,
      includeUat: false,
      now,
    });

    // All 3 unique SKUs considered (older rows NOT silently ignored) and duplicate rows deduped!
    expect(batch.slots.map((s) => s.sku)).toEqual([
      "FRZ-TBF-24X300ML-D3",
      "AW-075",
      "96MPL800L",
    ]);
    expect(batch.duplicateSkipped.map((d) => d.selection.id)).toEqual([
      "sel-frz-2",
      "sel-frz-3",
    ]);
    expect(batch.slots).toHaveLength(3);
  });

  it("enforces priority ordering, configurable cap=3, carry-forward, expiry, and UAT scope isolation", () => {
    const queue: QueueSelectionRecord[] = [
      makeSelection({
        id: "sel-low-prio",
        skus: ["SKU-A"],
        priority: 200,
        opportunity_score: 90,
        created_at: "2026-12-08T08:00:00.000Z",
      }),
      makeSelection({
        id: "sel-high-prio",
        skus: ["SKU-B"],
        priority: 10,
        opportunity_score: 65,
        created_at: "2026-12-08T09:00:00.000Z",
      }),
      makeSelection({
        id: "sel-score-95",
        skus: ["SKU-C"],
        priority: 100,
        opportunity_score: 95,
        created_at: "2026-12-08T10:00:00.000Z",
      }),
      makeSelection({
        id: "sel-score-80",
        skus: ["SKU-D"],
        priority: 100,
        opportunity_score: 80,
        created_at: "2026-12-08T11:00:00.000Z",
      }),
      makeSelection({
        id: "sel-expired",
        skus: ["SKU-EXP"],
        expires_at: "2026-12-01T00:00:00.000Z",
      }),
      makeSelection({
        id: "sel-uat-isolated",
        skus: ["96MP810L"],
        source_type: OVERSTOCK_SOURCE_TYPE_UAT_QUEUE,
        is_uat: true,
        priority: 1,
      }),
    ];

    const prodBatch = planOverstockQueueBatch(queue, {
      maxWeeklyPosts: 3,
      includeUat: false,
      now,
    });

    // UAT row MUST NOT leak into production campaign batch
    expect(prodBatch.slots.map((s) => s.sku)).toEqual([
      "SKU-B",
      "SKU-C",
      "SKU-D",
    ]);
    // 4th eligible row carries forward for next week
    expect(prodBatch.carryForward.map((s) => s.id)).toEqual(["sel-low-prio"]);
    // Expired row is excluded
    expect(prodBatch.expiredSkipped.map((s) => s.id)).toEqual(["sel-expired"]);

    // Isolated UAT run only consumes uat_queue selections
    const uatBatch = planOverstockQueueBatch(queue, {
      maxWeeklyPosts: 2,
      includeUat: true,
      now,
    });
    expect(uatBatch.slots.map((s) => s.sku)).toEqual(["96MP810L"]);
  });

  it("prevents concurrent consumption of already-claimed rows and re-claims after failure release", () => {
    const row = makeSelection({
      id: "sel-concurrent",
      skus: ["96MP810L"],
      status: "claiming",
      claimed_by_run_id: "run-1",
    });

    // Run 2 cannot plan a row already in 'claiming' status
    const run2Plan = planOverstockQueueBatch([row], {
      maxWeeklyPosts: 3,
      includeUat: false,
      now,
    });
    expect(run2Plan.slots).toHaveLength(0);

    // After Run 1 fails ideation and releases the claim back to 'queued', Run 2 picks it up safely
    const releasedRow: QueueSelectionRecord = {
      ...row,
      status: "queued",
      claimed_by_run_id: null,
      claimed_at: null,
    };
    const recoveredPlan = planOverstockQueueBatch([releasedRow], {
      maxWeeklyPosts: 3,
      includeUat: false,
      now,
    });
    expect(recoveredPlan.slots).toHaveLength(1);
    expect(recoveredPlan.slots[0].selectionId).toBe("sel-concurrent");
  });
});

describe("SKU Duplicate Prevention, 14-day Cooldown & Operator Override", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");

  it("blocks duplicate queued SKUs and active campaign SKUs without override", () => {
    const queuedBlock = evaluateSkuDuplicateStatus({
      sku: "96MP810L",
      existingSelections: [
        {
          id: "q1",
          skus: ["96MP810L"],
          status: "queued",
          source_type: "manual_queue",
          created_at: "2026-12-08T10:00:00.000Z",
        },
      ],
      existingPosts: [],
      cooldownDays: 14,
      now,
    });
    expect(queuedBlock.blocked).toBe(true);
    expect(queuedBlock.overridable).toBe(false);
    expect(queuedBlock.kind).toBe("already_queued");

    const activeBlock = evaluateSkuDuplicateStatus({
      sku: "96M918L",
      existingSelections: [],
      existingPosts: [
        {
          id: "post-active",
          overstock_sku: "96M918L",
          pipeline_stage: "ready",
          gate1_status: "approved",
          gate2_status: "pending",
          published_at: null,
          created_at: "2026-12-08T10:00:00.000Z",
        },
      ],
      cooldownDays: 14,
      now,
    });
    expect(activeBlock.blocked).toBe(true);
    expect(activeBlock.overridable).toBe(false);
    expect(activeBlock.kind).toBe("active_campaign");
  });

  it("enforces 14-day repeat cooldown and permits authorized override with recorded business justification", () => {
    const publishedPost = {
      id: "post-pub",
      overstock_sku: "96MP810L",
      pipeline_stage: "published",
      gate1_status: "approved",
      gate2_status: "approved",
      published_at: "2026-12-03T10:00:00.000Z", // 6 days ago
      created_at: "2026-12-01T10:00:00.000Z",
    };

    const blocked = evaluateSkuDuplicateStatus({
      sku: "96MP810L",
      existingSelections: [],
      existingPosts: [publishedPost],
      cooldownDays: 14,
      now,
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.overridable).toBe(true);
    expect(blocked.kind).toBe("recent_published_cooldown");

    const overridden = evaluateSkuDuplicateStatus({
      sku: "96MP810L",
      existingSelections: [],
      existingPosts: [publishedPost],
      cooldownDays: 14,
      overrideReason: "Approved Christmas clearance push by branch manager",
      now,
    });
    expect(overridden.blocked).toBe(false);

    // Past 14d cooldown clears automatically
    const oldPublish = {
      ...publishedPost,
      published_at: "2026-11-20T10:00:00.000Z",
    };
    const cleared = evaluateSkuDuplicateStatus({
      sku: "96MP810L",
      existingSelections: [],
      existingPosts: [oldPublish],
      cooldownDays: 14,
      now,
    });
    expect(cleared.blocked).toBe(false);
  });
});

describe("Hardened Pre-UAT Queue Concurrency, Partial Overlap & 2099-12-13 Isolation", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");

  it("blocks claiming a second queued row whose SKU is currently held in an active claiming row", () => {
    const selections: QueueSelectionRecord[] = [
      makeSelection({
        id: "in-flight",
        skus: ["96MP810L"],
        status: "claiming",
        claimed_by_run_id: "run-other",
        claimed_skus: ["96MP810L"],
        claimed_post_count: 1,
      }),
      makeSelection({
        id: "queued-dup",
        skus: ["96MP810L"],
        status: "queued",
      }),
      makeSelection({
        id: "queued-distinct",
        skus: ["96M918L"],
        status: "queued",
      }),
    ];

    const plan = planOverstockQueueBatch(selections, { maxWeeklyPosts: 3, now });
    expect(plan.slots.map((s) => s.sku)).toEqual(["96M918L"]);
    expect(plan.duplicateSkipped).toHaveLength(1);
    expect(plan.duplicateSkipped[0].selection.id).toBe("queued-dup");
    expect(plan.duplicateSkipped[0].winnerSelectionId).toBe("in-flight");
  });

  it("handles partial SKU overlap & post-cap without dropping remaining unconsumed SKUs", () => {
    const selections: QueueSelectionRecord[] = [
      makeSelection({
        id: "high-prio",
        skus: ["SKU-A"],
        post_count: 1,
        priority: 10,
      }),
      makeSelection({
        id: "multi-overlap",
        skus: ["SKU-A", "SKU-B"],
        post_count: 2,
        priority: 50,
      }),
    ];

    const plan = planOverstockQueueBatch(selections, { maxWeeklyPosts: 3, now });
    expect(plan.slots.map((s) => `${s.selectionId}:${s.sku}`)).toEqual([
      "high-prio:SKU-A",
      "multi-overlap:SKU-B",
    ]);
    // multi-overlap only allocated 1 of 2 requested posts so it must stay in carryForward
    const multiClaimed = plan.selectedSelections.find((s) => s.id === "multi-overlap");
    expect(multiClaimed?.claimed_post_count).toBe(1);
    expect(multiClaimed?.claimed_skus).toEqual(["SKU-B"]);
    expect(plan.carryForward.map((s) => s.id)).toContain("multi-overlap");

    // Next campaign: after SKU-B was persisted (consumed_post_count=1, consumed_skus=['SKU-B']),
    // only SKU-A remains to be planned.
    const nextPlan = planOverstockQueueBatch(
      [
        makeSelection({
          id: "multi-overlap",
          skus: ["SKU-A", "SKU-B"],
          post_count: 2,
          consumed_skus: ["SKU-B"],
          consumed_post_count: 1,
        }),
      ],
      { maxWeeklyPosts: 3, now }
    );
    expect(nextPlan.slots.map((s) => s.sku)).toEqual(["SKU-A"]);
    expect(nextPlan.slots).toHaveLength(1);
  });

  it("evaluates queued rows with null expires_at using created_at + configured validity days", () => {
    const selections: QueueSelectionRecord[] = [
      makeSelection({
        id: "expired-null-exp",
        skus: ["OLD-SKU"],
        created_at: "2026-12-01T10:00:00.000Z", // 8 days old > 7d default
        expires_at: null,
      }),
      makeSelection({
        id: "fresh-null-exp",
        skus: ["FRESH-SKU"],
        created_at: "2026-12-08T10:00:00.000Z", // 1 day old <= 7d default
        expires_at: null,
      }),
    ];

    const plan = planOverstockQueueBatch(selections, {
      maxWeeklyPosts: 3,
      validityDays: 7,
      now,
    });
    expect(plan.expiredSkipped.map((s) => s.id)).toEqual(["expired-null-exp"]);
    expect(plan.slots.map((s) => s.sku)).toEqual(["FRESH-SKU"]);
  });

  it("handles single-SKU multi-post cross-campaign remainder and cumulative existingRunPosts cap", () => {
    const singleMulti = makeSelection({
      id: "single-multi",
      skus: ["96M918L"],
      post_count: 3,
      consumed_skus: ["96M918L"],
      consumed_post_count: 1,
    });

    // Campaign 2 must still allocate remaining 2 posts (never permanently stuck queued)
    const planNext = planOverstockQueueBatch([singleMulti], {
      maxWeeklyPosts: 3,
      now,
    });
    expect(planNext.slots).toHaveLength(2);
    expect(planNext.slots.map((s) => s.sku)).toEqual(["96M918L", "96M918L"]);

    // Cumulative campaign cap: if 2 posts are already persisted/claimed for this run,
    // repeated planning with maxWeeklyPosts=3 may allocate at most 1 more post.
    const planCapped = planOverstockQueueBatch(
      [
        makeSelection({ id: "s1", skus: ["SKU-1"], post_count: 1 }),
        makeSelection({ id: "s2", skus: ["SKU-2"], post_count: 1 }),
      ],
      {
        maxWeeklyPosts: 3,
        existingRunPosts: 2,
        now,
      }
    );
    expect(planCapped.slots).toHaveLength(1);
    expect(planCapped.slots[0].sku).toBe("SKU-1");
    expect(planCapped.carryForward.map((s) => s.id)).toEqual(["s2"]);
  });

  it("enforces separate 2099-12-13 Overstock UAT campaign scope and $2.00 Claude / 7 CF limits", async () => {
    const {
      OVERSTOCK_CONTROLLED_UAT_WEEK_START,
      OVERSTOCK_UAT_CLAUDE_USD_CEILING,
      PHASE3_UAT_CLOUDFLARE_MAX,
      isControlledUatWeekStart,
    } = await import("@/lib/phase3-uat/controlled");

    expect(OVERSTOCK_CONTROLLED_UAT_WEEK_START).toBe("2099-12-13");
    expect(OVERSTOCK_UAT_CLAUDE_USD_CEILING).toBe(2);
    expect(PHASE3_UAT_CLOUDFLARE_MAX).toBe(7);
    expect(isControlledUatWeekStart("2099-12-13")).toBe(true);
    expect(isControlledUatWeekStart("2099-12-06")).toBe(true);
    expect(isControlledUatWeekStart("2026-12-09")).toBe(false);
  });
});
