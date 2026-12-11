import { describe, expect, it } from "vitest";

import {
  buildOverstockCampaignTracker,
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
});
