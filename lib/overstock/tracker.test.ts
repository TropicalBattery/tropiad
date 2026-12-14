import { describe, expect, it } from "vitest";

import {
  buildOverstockCampaignTracker,
  partitionOverstockTrackerEntries,
  type TrackerPostInput,
  type TrackerSelectionInput,
} from "@/lib/overstock/tracker";
import type { MinimalPhotoRecord } from "@/lib/products/photo-readiness";

function makeSel(
  overrides: Partial<TrackerSelectionInput> = {}
): TrackerSelectionInput {
  return {
    id: "sel-1",
    skus: ["96MPL800L"],
    post_count: 1,
    status: "queued",
    source_type: "ai_approved",
    priority: 100,
    opportunity_score: 84,
    source_recommendation_id: "rec-1",
    claimed_by_run_id: null,
    consumed_by_run_id: null,
    inventory_snapshot: { product_name: "Tropical Battery 96MPL800L" },
    created_at: "2026-12-08T12:00:00Z",
    created_by_email: "ops@tropicalbattery.com",
    ...overrides,
  };
}

function makePost(overrides: Partial<TrackerPostInput> = {}): TrackerPostInput {
  return {
    id: "post-1",
    run_id: "run-1",
    overstock_sku: "96MPL800L",
    overstock_selection_id: "sel-1",
    overstock_recommendation_id: "rec-1",
    overstock_inventory_snapshot: { product_name: "Tropical Battery 96MPL800L" },
    featured_product_id: "photo-1",
    gate1_status: "pending",
    gate2_status: "pending",
    pipeline_stage: "ideation",
    scheduled_at: null,
    published_at: null,
    archived_at: null,
    created_at: "2026-12-09T12:00:00Z",
    ...overrides,
  };
}

const activePhoto: MinimalPhotoRecord = {
  id: "photo-1",
  name: "Tropical Battery 96MPL800L",
  sku: "96MPL800L",
  suggested_sku: null,
  match_status: "confirmed",
  active: true,
  role: "primary",
  photo_url: "https://example.com/96mpl800l.jpg",
  optimized_url: null,
  thumbnail_url: null,
};

describe("buildOverstockCampaignTracker", () => {
  it("tracks queued selections with confirmed photo as queued and eligible to add to current campaign", () => {
    const entries = buildOverstockCampaignTracker({
      companySlug: "tropical-battery",
      selections: [makeSel()],
      posts: [],
      runWeekById: { "run-1": "2026-12-07" },
      productNameBySku: { "96MPL800L": "Tropical Battery 96MPL800L" },
      photos: [activePhoto],
      reconciliationById: {},
      canAddToCurrentCampaign: true,
      currentRunOverstockSkus: new Set(),
    });

    expect(entries).toHaveLength(1);
    expect(entries[0].lifecycleStatus).toBe("queued");
    expect(entries[0].photoReadiness).toBe("linkable");
    expect(entries[0].canAddToCurrentCampaign).toBe(true);
    expect(entries[0].productName).toBe("Tropical Battery 96MPL800L");
  });

  it("tracks consumed selections with linked posts across all campaign lifecycle states and deep-links to Content Workspace", () => {
    const scenarios: Array<{
      name: string;
      post: Partial<TrackerPostInput>;
      photos: MinimalPhotoRecord[];
      expectedLifecycle: string;
    }> = [
      {
        name: "photo_required when concept exists without confirmed photo",
        post: { id: "p-photo", featured_product_id: null, gate1_status: "pending" },
        photos: [],
        expectedLifecycle: "photo_required",
      },
      {
        name: "awaiting_approval when concept has confirmed photo in Gate 1",
        post: { id: "p-gate1", featured_product_id: "photo-1", gate1_status: "pending" },
        photos: [activePhoto],
        expectedLifecycle: "awaiting_approval",
      },
      {
        name: "in_production when Gate 1 approved and producing",
        post: {
          id: "p-prod",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          pipeline_stage: "producing",
        },
        photos: [activePhoto],
        expectedLifecycle: "in_production",
      },
      {
        name: "ready_for_review when creative ready at Gate 2",
        post: {
          id: "p-g2",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          gate2_status: "pending",
          pipeline_stage: "ready",
        },
        photos: [activePhoto],
        expectedLifecycle: "ready_for_review",
      },
      {
        name: "approved when Gate 2 approved",
        post: {
          id: "p-app",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          gate2_status: "approved",
          pipeline_stage: "ready",
        },
        photos: [activePhoto],
        expectedLifecycle: "approved",
      },
      {
        name: "scheduled when scheduled_at is set",
        post: {
          id: "p-sched",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          gate2_status: "approved",
          pipeline_stage: "scheduled",
          scheduled_at: "2026-12-12T14:00:00Z",
        },
        photos: [activePhoto],
        expectedLifecycle: "scheduled",
      },
      {
        name: "published when published_at is set",
        post: {
          id: "p-pub",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          gate2_status: "approved",
          pipeline_stage: "published",
          published_at: "2026-12-12T14:05:00Z",
        },
        photos: [activePhoto],
        expectedLifecycle: "published",
      },
      {
        name: "failed_or_rejected when failed or rejected",
        post: {
          id: "p-fail",
          featured_product_id: "photo-1",
          gate1_status: "approved",
          pipeline_stage: "failed",
        },
        photos: [activePhoto],
        expectedLifecycle: "failed_or_rejected",
      },
    ];

    for (const s of scenarios) {
      const entries = buildOverstockCampaignTracker({
        companySlug: "tropical-battery",
        selections: [
          makeSel({
            id: `sel-${s.post.id}`,
            status: "consumed",
            consumed_by_run_id: "run-1",
          }),
        ],
        posts: [
          makePost({
            ...s.post,
            overstock_selection_id: `sel-${s.post.id}`,
          }),
        ],
        runWeekById: { "run-1": "2026-12-07" },
        productNameBySku: { "96MPL800L": "Tropical Battery 96MPL800L" },
        photos: s.photos,
        reconciliationById: {},
        canAddToCurrentCampaign: false,
        currentRunOverstockSkus: new Set(["96MPL800L"]),
      });

      expect(entries, s.name).toHaveLength(1);
      expect(entries[0].lifecycleStatus, s.name).toBe(s.expectedLifecycle);
      expect(entries[0].campaignWeek, s.name).toBe("2026-12-07");
      const expectedArchiveSuffix =
        s.expectedLifecycle === "published" ? "&includeArchived=true" : "";
      expect(entries[0].workspaceHref, s.name).toBe(
        `/dashboard/tropical-battery/approve?week=2026-12-07&postId=${s.post.id}${expectedArchiveSuffix}`
      );
    }
  });

  it("tracks cancelled, expired, and claimed selections accurately", () => {
    const entries = buildOverstockCampaignTracker({
      companySlug: "tropical-battery",
      selections: [
        makeSel({ id: "sel-cancelled", status: "cancelled", skus: ["AW-075"] }),
        makeSel({
          id: "sel-claimed",
          status: "claimed",
          claimed_by_run_id: "run-1",
          skus: ["96MP805L"],
        }),
      ],
      posts: [],
      runWeekById: { "run-1": "2026-12-07" },
      productNameBySku: {
        "AW-075": "AW-075 Battery",
        "96MP805L": "96MP805L Battery",
      },
      photos: [
        { ...activePhoto, id: "p-805", sku: "96MP805L" },
      ],
      reconciliationById: {},
      canAddToCurrentCampaign: false,
      currentRunOverstockSkus: new Set(),
    });

    const cancelled = entries.find((e) => e.selectionId === "sel-cancelled");
    const claimed = entries.find((e) => e.selectionId === "sel-claimed");
    expect(cancelled?.lifecycleStatus).toBe("expired_or_cancelled");
    expect(claimed?.lifecycleStatus).toBe("added_to_campaign");
    expect(claimed?.campaignWeek).toBe("2026-12-07");
  });

  it("includes includeArchived=true on deep links for rejected posts so Content Workspace always opens them", () => {
    const entries = buildOverstockCampaignTracker({
      companySlug: "tropical-battery",
      selections: [
        makeSel({
          id: "sel-rej",
          status: "consumed",
          consumed_by_run_id: "run-1",
        }),
      ],
      posts: [
        makePost({
          id: "p-rej",
          overstock_selection_id: "sel-rej",
          gate1_status: "rejected",
          pipeline_stage: "rejected",
        }),
      ],
      runWeekById: { "run-1": "2026-12-07" },
      productNameBySku: { "96MPL800L": "Tropical Battery 96MPL800L" },
      photos: [activePhoto],
      reconciliationById: {},
      canAddToCurrentCampaign: false,
      currentRunOverstockSkus: new Set(),
    });

    expect(entries[0].lifecycleStatus).toBe("failed_or_rejected");
    expect(entries[0].workspaceHref).toBe(
      "/dashboard/tropical-battery/approve?week=2026-12-07&postId=p-rej&includeArchived=true"
    );
  });

  it("keeps one current status per SKU and moves duplicate and older rows to history", () => {
    const entries = buildOverstockCampaignTracker({
      companySlug: "tropical-battery",
      selections: [
        makeSel({
          id: "sel-history",
          status: "consumed",
          skus: ["FRZ-TBF-24X300ML-D3"],
          created_at: "2026-09-09T17:36:37Z",
          source_recommendation_id: null,
        }),
        makeSel({
          id: "sel-campaign",
          status: "consumed",
          skus: ["FRZ-TBF-24X300ML-D3"],
          consumed_by_run_id: "run-1",
          created_at: "2026-12-08T16:08:03Z",
          source_recommendation_id: "rec-dec",
        }),
        makeSel({
          id: "sel-dup",
          status: "queued",
          skus: ["FRZ-TBF-24X300ML-D3"],
          created_at: "2026-12-08T16:08:13Z",
          source_recommendation_id: "rec-dup",
        }),
        makeSel({
          id: "sel-queued",
          status: "queued",
          skus: ["96V-LP12-4.5"],
          created_at: "2026-12-11T01:14:29Z",
        }),
      ],
      posts: [
        makePost({
          id: "post-frz",
          overstock_sku: "FRZ-TBF-24X300ML-D3",
          overstock_selection_id: "sel-campaign",
          overstock_recommendation_id: "rec-dec",
          featured_product_id: null,
        }),
      ],
      runWeekById: { "run-1": "2026-12-07" },
      productNameBySku: {
        "FRZ-TBF-24X300ML-D3": "Brake fluid",
        "96V-LP12-4.5": "LP12 battery",
      },
      photos: [],
      reconciliationById: {
        "sel-dup": {
          recommendedAction: "supersede_duplicate",
          duplicateOfId: "sel-newer",
          isExpired: false,
          note: "Duplicate SKU",
        },
      },
      canAddToCurrentCampaign: false,
      currentRunOverstockSkus: new Set(["FRZ-TBF-24X300ML-D3"]),
    });

    const partitioned = partitionOverstockTrackerEntries(entries);
    expect(partitioned.current.map((entry) => entry.sku).sort()).toEqual([
      "96V-LP12-4.5",
      "FRZ-TBF-24X300ML-D3",
    ]);
    expect(
      partitioned.current.find((entry) => entry.sku === "FRZ-TBF-24X300ML-D3")
        ?.postId
    ).toBe("post-frz");
    expect(partitioned.history.map((entry) => entry.selectionId).sort()).toEqual(
      ["sel-dup", "sel-history"]
    );
  });

  it("includes a standalone overstock advertisement with a workspace week that can show it", () => {
    const entries = buildOverstockCampaignTracker({
      companySlug: "tropical-battery",
      selections: [],
      posts: [
        makePost({
          id: "post-standalone",
          run_id: null,
          overstock_sku: "96MP805",
          overstock_selection_id: null,
          overstock_recommendation_id: null,
          gate1_status: "approved",
          gate2_status: "pending",
          pipeline_stage: "ready",
        }),
      ],
      runWeekById: { "run-1": "2026-12-07" },
      productNameBySku: { "96MP805": "96MP805 battery" },
      photos: [activePhoto],
      reconciliationById: {},
      canAddToCurrentCampaign: false,
      currentRunOverstockSkus: new Set(),
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]?.sku).toBe("96MP805");
    expect(entries[0]?.runId).toBeNull();
    expect(entries[0]?.campaignWeek).toBeNull();
    expect(entries[0]?.lifecycleStatus).toBe("ready_for_review");
    expect(entries[0]?.workspaceHref).toBe(
      "/dashboard/tropical-battery/approve?week=all&postId=post-standalone"
    );
  });
});
