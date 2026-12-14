import { describe, expect, it, vi } from "vitest";

import type { BrandConfig } from "@/lib/supabase/types";
import {
  executeGenerateAdNow,
  resumeStandaloneAdvertisement,
  type GenerateAdNowDeps,
  type StandaloneAdPost,
} from "@/lib/overstock/generate-ad-now";
import type { OverstockPolicyConfig } from "@/lib/overstock/config";
import { evaluateMarketingReadiness } from "@/lib/overstock/readiness";
import { selectReadyForMarketingProducts } from "@/lib/overstock/ready-marketing";
import { standaloneGenerateLockId } from "@/lib/overstock/standalone-lock";
import type { InventoryValidationSnapshot } from "@/lib/overstock/validation";
import type { StandaloneLockRow } from "@/lib/overstock/standalone-lock";
import { getAvailableActions } from "@/lib/content/workspace";
import type { Post } from "@/lib/supabase/types";
import type { OverstockItem } from "@/lib/queries/overstock";

const NOW = new Date("2026-12-14T16:00:00.000Z");
const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";

const policy: OverstockPolicyConfig = {
  maxWeeklyOverstockConcepts: 3,
  recommendationValidityDays: 7,
  repeatCooldownDays: 14,
  inventoryMaxStaleHours: 48,
  staleClaimMinutes: 30,
};

const brand = {
  active_platforms: ["Instagram", "Facebook"],
} as BrandConfig;

function inventoryFor(
  sku: string,
  overrides: Partial<InventoryValidationSnapshot> = {}
): InventoryValidationSnapshot {
  return {
    sku,
    productName: `${sku} battery`,
    isActive: true,
    isDiscontinued: false,
    quantityAvailable: 80,
    stockPosition: 80,
    monthsOfCover: 12,
    overstockEligible: true,
    sellingPrice: 18500,
    landedCostLocal: 9000,
    lastSyncAt: "2026-12-14T10:00:00.000Z",
    ...overrides,
  };
}

function readyItem(sku: string, excessValue: number): OverstockItem {
  return {
    sku,
    product_name: `${sku} battery`,
    quantity_available: 80,
    stock_position: 80,
    months_of_cover: 12,
    excess_units: 40,
    excess_value_local: excessValue,
  };
}

type Harness = {
  deps: GenerateAdNowDeps;
  posts: StandaloneAdPost[];
  locks: Map<string, StandaloneLockRow>;
  generateConcept: ReturnType<typeof vi.fn>;
  generateCaption: ReturnType<typeof vi.fn>;
  produceVisual: ReturnType<typeof vi.fn>;
  insertPost: ReturnType<typeof vi.fn>;
};

function createHarness(options?: {
  inventory?: InventoryValidationSnapshot | null;
  photo?: boolean;
  generateDelayMs?: number;
  failVisual?: boolean;
  existingPosts?: StandaloneAdPost[];
}): Harness {
  const posts: StandaloneAdPost[] = [...(options?.existingPosts ?? [])];
  const locks = new Map<string, StandaloneLockRow>();
  let seq = 1;

  const generateConcept = vi.fn(async ({ sku, aspectRatio, platform }) => {
    if (options?.generateDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.generateDelayMs));
    }
    return {
      postRow: {
        company_id: COMPANY_ID,
        run_id: null,
        overstock_selection_id: null,
        overstock_sku: sku,
        platform: platform === "facebook" ? "Facebook" : "Instagram",
        content_type: "Image",
        concept: `Promote ${sku}`,
        featured_product_id: "photo-1",
        gate1_status: "approved",
        gate2_status: "pending",
        pipeline_stage: "copywriting",
        production_mode: "protected_product",
        aspect_ratio: aspectRatio,
        publication_authorization_status: "none",
        creative_brief: {
          headline: "Power that lasts",
          supporting_text: "Ready for the road ahead.",
          call_to_action: "Visit Tropical Battery",
          production_mode: "protected_product",
          featured_product_sku: sku,
        },
      },
      featuredProductId: "photo-1",
      hasConfirmedPhoto: true,
    };
  });

  const generateCaption = vi.fn(async (_companyId, postId: string) => {
    const post = posts.find((row) => row.id === postId);
    if (post) {
      post.caption = "Visit Tropical Battery today.";
      post.pipeline_stage = "visual";
    }
  });

  const produceVisual = vi.fn(async ({ postId }: { postId: string }) => {
    const post = posts.find((row) => row.id === postId);
    if (!post) return;
    if (options?.failVisual) {
      post.visual_prompt = "protected product still";
      post.pipeline_stage = "failed";
      post.error_message = "Simulated composition failure";
      throw new Error("Simulated composition failure");
    }
    post.visual_prompt = post.visual_prompt || "protected product still";
    post.image_url = `https://cdn.example/${postId}.jpg`;
    post.pipeline_stage = "ready";
    post.gate2_status = "pending";
  });

  const insertPost = vi.fn(async (postRow: Record<string, unknown>) => {
    const post: StandaloneAdPost = {
      id: `post-${seq++}`,
      company_id: COMPANY_ID,
      run_id: (postRow.run_id as string | null) ?? null,
      overstock_sku: String(postRow.overstock_sku ?? ""),
      overstock_selection_id:
        (postRow.overstock_selection_id as string | null) ?? null,
      pipeline_stage: String(postRow.pipeline_stage ?? "copywriting"),
      gate1_status: String(postRow.gate1_status ?? "approved"),
      gate2_status: String(postRow.gate2_status ?? "pending"),
      archived_at: null,
      published_at: null,
      concept: String(postRow.concept ?? ""),
      caption: null,
      visual_prompt: null,
      image_url: null,
      featured_product_id: String(postRow.featured_product_id ?? ""),
      platform: String(postRow.platform ?? "Instagram"),
      content_type: "Image",
      publication_authorization_status: String(
        postRow.publication_authorization_status ?? "none"
      ),
      created_at: NOW.toISOString(),
      error_message: null,
    };
    posts.push(post);
    return post;
  });

  const deps: GenerateAdNowDeps = {
    companyId: COMPANY_ID,
    companySlug: "tropical-battery",
    operatorEmail: "ops@tropicalbattery.com",
    policy,
    now: () => NOW,
    loadBrand: async () => brand,
    loadBrandConfig: async () => brand,
    loadConfirmedPhoto: async (sku) =>
      options?.photo === false
        ? null
        : {
            id: "photo-1",
            sku,
            match_status: "confirmed",
            active: true,
            photo_url: "https://cdn.example/product.jpg",
            optimized_url: "https://cdn.example/product.jpg",
            thumbnail_url: "https://cdn.example/product-thumb.jpg",
          },
    loadLiveInventory: async (sku) =>
      options?.inventory === undefined ? inventoryFor(sku) : options.inventory,
    loadDuplicateInputs: async () => ({
      selections: [],
      posts: posts.map((post) => ({
        id: post.id,
        overstock_sku: post.overstock_sku,
        featured_product_sku: post.overstock_sku,
        concept: post.concept,
        pipeline_stage: post.pipeline_stage,
        gate1_status: post.gate1_status,
        gate2_status: post.gate2_status,
        published_at: post.published_at ?? null,
        created_at: post.created_at,
        archived_at: post.archived_at,
      })),
    }),
    findStandalonePosts: async (sku) =>
      posts.filter(
        (post) =>
          (post.overstock_sku ?? "").toUpperCase() === sku.trim().toUpperCase()
      ),
    getLock: async (lockId) => locks.get(lockId) ?? null,
    insertLock: async ({ id, sku, claimedAt }) => {
      if (locks.has(id)) return "conflict";
      locks.set(id, {
        id,
        status: "claiming",
        claimed_at: claimedAt,
        selection_reason: "standalone_generate_ad_now",
        skus: [sku],
      });
      return "inserted";
    },
    reclaimLock: async ({ lockId, claimedAt, allowedStatuses, staleBeforeIso }) => {
      const lock = locks.get(lockId);
      if (!lock) return false;
      const claimedAtMs = lock.claimed_at ? Date.parse(lock.claimed_at) : 0;
      const staleClaim =
        lock.status === "claiming" &&
        (!lock.claimed_at || claimedAtMs <= Date.parse(staleBeforeIso));
      if (!allowedStatuses.includes(lock.status) && !staleClaim) return false;
      if (lock.status === "claiming" && !staleClaim) return false;
      locks.set(lockId, { ...lock, status: "claiming", claimed_at: claimedAt });
      return true;
    },
    touchLock: async (lockId, claimedAt) => {
      const lock = locks.get(lockId);
      if (lock?.status === "claiming") {
        locks.set(lockId, { ...lock, claimed_at: claimedAt });
      }
    },
    markLockConsumed: async (lockId) => {
      const lock = locks.get(lockId);
      if (lock) locks.set(lockId, { ...lock, status: "consumed", claimed_at: null });
    },
    cancelLock: async (lockId) => {
      const lock = locks.get(lockId);
      if (lock?.status === "claiming") {
        locks.set(lockId, { ...lock, status: "cancelled", claimed_at: null });
      }
    },
    generateConcept,
    insertPost,
    markPostFailed: async (postId, message) => {
      const post = posts.find((row) => row.id === postId);
      if (post) {
        post.pipeline_stage = "failed";
        post.error_message = message;
      }
    },
    generateCaption,
    produceVisual,
    reloadPost: async (postId) => posts.find((row) => row.id === postId) ?? null,
  };

  return { deps, posts, locks, generateConcept, generateCaption, produceVisual, insertPost };
}

describe("Generate Ad Now eligibility", () => {
  it("keeps 96MP805, AC-310, and 96MA807 ready when inventory and photos qualify", () => {
    const skus = ["96MP805", "AC-310", "96MA807"] as const;
    const readinessBySku = Object.fromEntries(
      skus.map((sku) => {
        const inventory = inventoryFor(sku);
        return [
          sku,
          evaluateMarketingReadiness({
            sku,
            productName: inventory.productName,
            quantityAvailable: inventory.quantityAvailable,
            stockPosition: inventory.stockPosition,
            monthsOfCover: inventory.monthsOfCover,
            overstockEligible: inventory.overstockEligible,
            lastSyncAt: inventory.lastSyncAt,
            maxStaleHours: policy.inventoryMaxStaleHours,
            hasConfirmedPhoto: true,
            now: NOW,
          }),
        ];
      })
    );

    expect(
      skus.every((sku) => readinessBySku[sku].state === "ready_for_marketing")
    ).toBe(true);

    const ready = selectReadyForMarketingProducts({
      items: [
        readyItem("96MP805", 5477793),
        readyItem("AC-310", 530657),
        readyItem("96MA807", 257981),
      ],
      readinessBySku,
    });
    expect(ready.map((row) => row.sku)).toEqual([
      "96MP805",
      "AC-310",
      "96MA807",
    ]);
  });
});

describe("executeGenerateAdNow", () => {
  it("requires explicit confirmation before any paid work", async () => {
    const harness = createHarness();
    const outcome = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: false },
      harness.deps
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.httpStatus).toBe(400);
    expect(harness.generateConcept).not.toHaveBeenCalled();
    expect(harness.locks.size).toBe(0);
  });

  it("revalidates inventory and refuses stale or unavailable stock", async () => {
    const harness = createHarness({
      inventory: inventoryFor("96MP805", {
        lastSyncAt: "2026-12-01T00:00:00.000Z",
      }),
    });
    const outcome = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true },
      harness.deps
    );
    expect(outcome.ok).toBe(false);
    expect(harness.generateConcept).not.toHaveBeenCalled();
  });

  it("creates a standalone Gate 2 advertisement without a campaign run", async () => {
    const harness = createHarness();
    const outcome = await executeGenerateAdNow(
      {
        sku: "96MP805",
        confirmed: true,
        platform: "instagram",
        aspectRatio: "4:5",
      },
      harness.deps
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.httpStatus).toBe(201);
    expect(outcome.data.post.run_id).toBeNull();
    expect(outcome.data.post.overstock_sku).toBe("96MP805");
    expect(outcome.data.post.overstock_selection_id).toBeNull();
    expect(outcome.data.post.gate1_status).toBe("approved");
    expect(outcome.data.post.gate2_status).toBe("pending");
    expect(outcome.data.post.publication_authorization_status).toBe("none");
    expect(outcome.data.post.featured_product_id).toBe("photo-1");
    expect(outcome.data.consumedWeeklySlot).toBe(false);
    expect(outcome.data.publicationAuthorized).toBe(false);
    expect(outcome.data.links.viewAdvertisement).toContain("week=all");
    expect(outcome.data.links.editInCreativeCenter).toContain(
      "/creative/from-post/"
    );
    expect(harness.generateConcept).toHaveBeenCalledTimes(1);
    expect(harness.generateCaption).toHaveBeenCalledTimes(1);
    expect(harness.produceVisual).toHaveBeenCalledTimes(1);
    const lockId = standaloneGenerateLockId(COMPANY_ID, "96MP805");
    expect(harness.locks.get(lockId)?.status).toBe("consumed");
  });

  it("prevents concurrent requests from creating duplicate advertisements or charges", async () => {
    const harness = createHarness({ generateDelayMs: 40 });
    const [first, second] = await Promise.all([
      executeGenerateAdNow(
        { sku: "96MP805", confirmed: true },
        harness.deps
      ),
      executeGenerateAdNow(
        { sku: "96MP805", confirmed: true },
        harness.deps
      ),
    ]);

    const successes = [first, second].filter((outcome) => outcome.ok);
    const blocked = [first, second].filter((outcome) => !outcome.ok);
    expect(successes).toHaveLength(1);
    expect(blocked).toHaveLength(1);
    if (!blocked[0].ok) expect(blocked[0].httpStatus).toBe(409);
    expect(harness.insertPost).toHaveBeenCalledTimes(1);
    expect(harness.generateConcept).toHaveBeenCalledTimes(1);
    expect(harness.posts).toHaveLength(1);
  });

  it("returns the existing advertisement on a repeated request without a second charge", async () => {
    const harness = createHarness();
    const first = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true },
      harness.deps
    );
    const second = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true },
      harness.deps
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.data.reusedExisting).toBe(true);
    expect(second.data.post.id).toBe(first.data.post.id);
    expect(harness.generateConcept).toHaveBeenCalledTimes(1);
    expect(harness.posts).toHaveLength(1);
  });

  it("recovers a failed standalone advertisement without regenerating the concept", async () => {
    const harness = createHarness({ failVisual: true });
    const failed = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true },
      harness.deps
    );
    expect(failed.ok).toBe(false);
    expect(harness.posts[0]?.pipeline_stage).toBe("failed");
    expect(harness.posts[0]?.caption).toBe("Visit Tropical Battery today.");

    harness.produceVisual.mockImplementation(async ({ postId }: { postId: string }) => {
      const post = harness.posts.find((row) => row.id === postId);
      if (!post) return;
      post.image_url = `https://cdn.example/${postId}.jpg`;
      post.pipeline_stage = "ready";
    });

    const recovered = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true, retry: true },
      harness.deps
    );
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.recovered).toBe(true);
    expect(recovered.data.post.id).toBe(harness.posts[0]?.id);
    expect(harness.generateConcept).toHaveBeenCalledTimes(1);
    expect(harness.generateCaption).toHaveBeenCalledTimes(1);
    expect(harness.produceVisual.mock.calls.at(-1)?.[0]).toMatchObject({
      imageOnly: true,
    });
  });

  it("does not automatically retry a failed advertisement", async () => {
    const harness = createHarness({
      existingPosts: [
        {
          id: "post-failed",
          run_id: null,
          overstock_sku: "96MP805",
          overstock_selection_id: null,
          pipeline_stage: "failed",
          gate1_status: "approved",
          gate2_status: "pending",
          archived_at: null,
          concept: "Promote 96MP805",
          caption: "Saved caption",
          visual_prompt: "saved prompt",
          image_url: null,
          featured_product_id: "photo-1",
          platform: "Instagram",
          content_type: "Image",
          publication_authorization_status: "none",
          created_at: NOW.toISOString(),
        },
      ],
    });
    const outcome = await executeGenerateAdNow(
      { sku: "96MP805", confirmed: true },
      harness.deps
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.httpStatus).toBe(409);
      expect(outcome.meta?.retryRequired).toBe(true);
    }
    expect(harness.generateConcept).not.toHaveBeenCalled();
    expect(harness.produceVisual).not.toHaveBeenCalled();
  });
});

describe("standalone review and publication safeguards", () => {
  it("offers Gate 2 review and Creative Center editing without publication authorization", () => {
    const post = {
      id: "post-1",
      company_id: COMPANY_ID,
      platform: "Instagram",
      content_type: "Image",
      content_category: "promotional",
      concept: "Promote 96MP805",
      caption: "Caption",
      hashtags: [],
      image_url: "https://cdn.example/ad.jpg",
      video_url: null,
      video_operation_id: null,
      branded_video_url: null,
      scheduled_at: null,
      suggested_time_tag: null,
      suggested_scheduled_at: null,
      published_at: null,
      zernio_post_id: null,
      run_id: null,
      gate1_status: "approved",
      gate2_status: "pending",
      gate1_reviewed_at: NOW.toISOString(),
      gate2_reviewed_at: null,
      edit_feedback: null,
      paperclip_job_id: null,
      pipeline_stage: "ready",
      error_message: null,
      visual_prompt: "prompt",
      media_provider: "protected-composition",
      media_generation_attempts: 1,
      impressions: null,
      reach: null,
      engagement: null,
      clicks: null,
      analytics_pulled_at: null,
      featured_product_id: "photo-1",
      voice_over_script: null,
      overstock_recommendation_id: null,
      overstock_sku: "96MP805",
      overstock_selection_id: null,
      publication_authorization_status: "none",
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    } as Post;

    const actions = getAvailableActions(post, { canAuthorize: true });
    expect(actions).toContain("approve_creative");
    expect(actions).toContain("edit_creative");
    expect(actions).not.toContain("authorize_publication");
  });
});

describe("resumeStandaloneAdvertisement", () => {
  it("reuses an existing caption during explicit recovery", async () => {
    const harness = createHarness({
      existingPosts: [
        {
          id: "post-recover",
          run_id: null,
          overstock_sku: "AC-310",
          overstock_selection_id: null,
          pipeline_stage: "failed",
          gate1_status: "approved",
          gate2_status: "pending",
          archived_at: null,
          concept: "Promote AC-310",
          caption: "Existing caption",
          visual_prompt: null,
          image_url: null,
          featured_product_id: "photo-1",
          platform: "Instagram",
          content_type: "Image",
          publication_authorization_status: "none",
          created_at: NOW.toISOString(),
        },
      ],
    });

    const outcome = await resumeStandaloneAdvertisement(
      "post-recover",
      harness.deps
    );
    expect(outcome.ok).toBe(true);
    expect(harness.generateCaption).not.toHaveBeenCalled();
    expect(harness.generateConcept).not.toHaveBeenCalled();
    expect(harness.produceVisual).toHaveBeenCalledTimes(1);
  });
});
