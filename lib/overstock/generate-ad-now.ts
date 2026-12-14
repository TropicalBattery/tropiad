import type { BrandConfig } from "@/lib/supabase/types";
import type { Platform } from "@/lib/agents/copywriter";
import {
  defaultStandaloneAspectRatio,
  isStandaloneAdAspectRatio,
  isStandaloneAdPlatform,
  STANDALONE_AD_COST_ESTIMATE_USD,
  type StandaloneAdPlatform,
} from "@/lib/overstock/generate-ad-now-estimate";
import type { OverstockPolicyConfig } from "@/lib/overstock/config";
import {
  evaluateSkuDuplicateStatus,
  type loadDuplicateCheckInputs,
} from "@/lib/overstock/duplicates";

type DuplicateCheckInputs = Awaited<ReturnType<typeof loadDuplicateCheckInputs>>;
import {
  evaluateInventoryAndOfferValidation,
  type InventoryValidationSnapshot,
} from "@/lib/overstock/validation";
import { evaluateMarketingReadiness } from "@/lib/overstock/readiness";
import {
  isStandaloneGenerateLock,
  standaloneGenerateLockId,
  STANDALONE_GENERATE_LOCK_REASON,
  STANDALONE_LOCK_SOURCE_TYPE,
  type StandaloneLockRow,
} from "@/lib/overstock/standalone-lock";
import type { AspectRatio } from "@/lib/creative/types";
import { getStandaloneAdMaxExpenditureUsd } from "@/lib/overstock/generate-ad-now-budget";

export const STANDALONE_AD_STALE_LOCK_MS = 30 * 60 * 1000;

export type GenerateAdNowRequest = {
  confirmed?: boolean;
  sku?: string;
  platform?: string;
  aspectRatio?: string;
  retry?: boolean;
  cooldownOverrideReason?: string;
};

export type StandaloneAdPost = {
  id: string;
  company_id?: string;
  run_id: string | null;
  overstock_sku: string | null;
  overstock_selection_id: string | null;
  pipeline_stage: string;
  gate1_status: string;
  gate2_status: string;
  archived_at: string | null;
  published_at?: string | null;
  concept: string | null;
  caption: string | null;
  visual_prompt: string | null;
  image_url: string | null;
  featured_product_id: string | null;
  platform: string;
  content_type: string;
  content_category?: string | null;
  publication_authorization_status?: string | null;
  created_at: string;
  error_message?: string | null;
};

export type ConfirmedProductPhoto = {
  id: string;
  sku: string | null;
  match_status: string | null;
  active: boolean | null;
  photo_url: string | null;
  optimized_url: string | null;
  thumbnail_url: string | null;
};

export type GenerateAdNowLinks = {
  viewAdvertisement: string;
  editInCreativeCenter: string;
};

export type GenerateAdNowSuccess = {
  post: StandaloneAdPost;
  reusedExisting: boolean;
  recovered: boolean;
  consumedWeeklySlot: false;
  publicationAuthorized: false;
  gate2Status: string;
  links: GenerateAdNowLinks;
  message: string;
  estimatedCostUsd: number;
};

export type GenerateAdNowOutcome =
  | { ok: true; httpStatus: number; data: GenerateAdNowSuccess }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      meta?: Record<string, unknown>;
    };

export type GenerateAdNowDeps = {
  companyId: string;
  companySlug: string;
  operatorEmail: string | null;
  policy: OverstockPolicyConfig;
  now?: () => Date;
  loadBrand: () => Promise<Pick<BrandConfig, "active_platforms">>;
  loadConfirmedPhoto: (sku: string) => Promise<ConfirmedProductPhoto | null>;
  loadLiveInventory: (
    sku: string
  ) => Promise<InventoryValidationSnapshot | null>;
  loadDuplicateInputs: (
    companyId: string,
    cooldownDays: number
  ) => Promise<DuplicateCheckInputs>;
  findStandalonePosts: (sku: string) => Promise<StandaloneAdPost[]>;
  getLock: (lockId: string) => Promise<StandaloneLockRow | null>;
  insertLock: (row: {
    id: string;
    companyId: string;
    sku: string;
    claimedAt: string;
    operatorEmail: string | null;
  }) => Promise<"inserted" | "conflict">;
  reclaimLock: (params: {
    lockId: string;
    claimedAt: string;
    allowedStatuses: string[];
    staleBeforeIso: string;
  }) => Promise<boolean>;
  touchLock: (lockId: string, claimedAt: string) => Promise<void>;
  markLockConsumed: (lockId: string, consumedAt: string) => Promise<void>;
  cancelLock: (lockId: string) => Promise<void>;
  generateConcept: (params: {
    companyId: string;
    sku: string;
    productName: string;
    platform: StandaloneAdPlatform;
    aspectRatio: AspectRatio;
    inventorySnapshot: Record<string, unknown> | null;
    sellingPrice: number | null;
  }) => Promise<{
    postRow: Record<string, unknown>;
    featuredProductId: string | null;
    hasConfirmedPhoto: boolean;
  }>;
  insertPost: (postRow: Record<string, unknown>) => Promise<StandaloneAdPost>;
  markPostFailed: (postId: string, message: string) => Promise<void>;
  generateCaption: (
    companyId: string,
    postId: string,
    platform: Platform,
    concept: string
  ) => Promise<void>;
  produceVisual: (params: {
    postId: string;
    companyId: string;
    concept: string;
    brandConfig: BrandConfig;
    imageOnly: boolean;
  }) => Promise<void>;
  reloadPost: (postId: string) => Promise<StandaloneAdPost | null>;
  loadBrandConfig: () => Promise<BrandConfig>;
};

export function isStandaloneOverstockPost(
  post: Pick<
    StandaloneAdPost,
    "run_id" | "overstock_sku" | "overstock_selection_id"
  >
): boolean {
  return (
    !post.run_id &&
    Boolean(post.overstock_sku?.trim()) &&
    !post.overstock_selection_id
  );
}

export function standaloneAdvertisementLinks(
  companySlug: string,
  postId: string
): GenerateAdNowLinks {
  const query = new URLSearchParams({
    week: "all",
    postId,
  });
  return {
    viewAdvertisement: `/dashboard/${companySlug}/approve?${query.toString()}`,
    editInCreativeCenter: `/dashboard/${companySlug}/creative/from-post/${postId}`,
  };
}

function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase();
}

function isRejectedOrArchived(post: StandaloneAdPost): boolean {
  return (
    Boolean(post.archived_at) ||
    post.pipeline_stage === "rejected" ||
    post.gate1_status === "rejected" ||
    post.gate2_status === "rejected"
  );
}

function pickLatest(posts: StandaloneAdPost[]): StandaloneAdPost | null {
  return (
    [...posts].sort((left, right) =>
      right.created_at.localeCompare(left.created_at)
    )[0] ?? null
  );
}

function successPayload(params: {
  companySlug: string;
  post: StandaloneAdPost;
  reusedExisting: boolean;
  recovered: boolean;
  message: string;
}): GenerateAdNowSuccess {
  return {
    post: params.post,
    reusedExisting: params.reusedExisting,
    recovered: params.recovered,
    consumedWeeklySlot: false,
    publicationAuthorized: false,
    gate2Status: params.post.gate2_status,
    links: standaloneAdvertisementLinks(params.companySlug, params.post.id),
    message: params.message,
    estimatedCostUsd: STANDALONE_AD_COST_ESTIMATE_USD.total,
  };
}

function platformForCaption(platform: string): Platform {
  const normalized = platform.trim().toLowerCase();
  if (normalized === "facebook") return "facebook";
  return "instagram";
}

async function produceStandaloneStages(
  deps: GenerateAdNowDeps,
  post: StandaloneAdPost
): Promise<StandaloneAdPost> {
  const concept = (post.concept ?? "").trim();
  if (!concept) {
    throw new Error(
      "Standalone advertisement is missing its concept; refusing to regenerate automatically."
    );
  }

  if (!(post.caption ?? "").trim()) {
    await deps.generateCaption(
      deps.companyId,
      post.id,
      platformForCaption(post.platform),
      concept
    );
  }

  const latest = (await deps.reloadPost(post.id)) ?? post;
  if (
    latest.pipeline_stage === "ready" &&
    (latest.image_url ?? "").trim()
  ) {
    return latest;
  }

  const brandConfig = await deps.loadBrandConfig();
  const imageOnly = Boolean((latest.visual_prompt ?? "").trim());
  await deps.produceVisual({
    postId: latest.id,
    companyId: deps.companyId,
    concept,
    brandConfig,
    imageOnly,
  });

  const produced = await deps.reloadPost(latest.id);
  if (!produced) {
    throw new Error("Standalone advertisement could not be reloaded after production.");
  }
  return produced;
}

export async function resumeStandaloneAdvertisement(
  postId: string,
  deps: GenerateAdNowDeps
): Promise<GenerateAdNowOutcome> {
  const post = await deps.reloadPost(postId);
  if (!post || !isStandaloneOverstockPost(post)) {
    return {
      ok: false,
      httpStatus: 409,
      error: "This advertisement is not a standalone overstock generation.",
    };
  }
  if (isRejectedOrArchived(post) || post.pipeline_stage === "published") {
    return {
      ok: false,
      httpStatus: 409,
      error: "This standalone advertisement cannot be recovered in its current state.",
    };
  }

  const lockId = standaloneGenerateLockId(
    deps.companyId,
    post.overstock_sku ?? ""
  );
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const staleBeforeIso = new Date(
    Date.parse(nowIso) - STANDALONE_AD_STALE_LOCK_MS
  ).toISOString();

  const existingLock = await deps.getLock(lockId);
  if (!existingLock) {
    const inserted = await deps.insertLock({
      id: lockId,
      companyId: deps.companyId,
      sku: post.overstock_sku ?? "",
      claimedAt: nowIso,
      operatorEmail: deps.operatorEmail,
    });
    if (inserted === "conflict") {
      const raced = await deps.getLock(lockId);
      const claimedAtMs = raced?.claimed_at ? Date.parse(raced.claimed_at) : 0;
      if (
        raced?.status === "claiming" &&
        Number.isFinite(claimedAtMs) &&
        claimedAtMs > Date.parse(staleBeforeIso)
      ) {
        return {
          ok: false,
          httpStatus: 409,
          error:
            "Standalone advertisement recovery is already in progress for this SKU.",
        };
      }
    }
  } else if (existingLock.status === "claiming") {
    const claimedAtMs = existingLock.claimed_at
      ? Date.parse(existingLock.claimed_at)
      : 0;
    if (
      Number.isFinite(claimedAtMs) &&
      claimedAtMs > Date.parse(staleBeforeIso)
    ) {
      const current = await deps.reloadPost(postId);
      if (current?.pipeline_stage === "producing") {
        return {
          ok: false,
          httpStatus: 409,
          error:
            "Standalone advertisement production is already in progress.",
        };
      }
    }
  }

  const reclaimed = await deps.reclaimLock({
    lockId,
    claimedAt: nowIso,
    allowedStatuses: ["cancelled", "queued", "consumed", "claiming"],
    staleBeforeIso,
  });
  if (!reclaimed && existingLock?.status !== "consumed") {
    // A fresh claiming lock owned by this recovery is acceptable.
    const currentLock = await deps.getLock(lockId);
    if (currentLock?.status !== "claiming" && currentLock?.status !== "consumed") {
      return {
        ok: false,
        httpStatus: 409,
        error: "Could not acquire the standalone advertisement recovery lock.",
      };
    }
  }

  try {
    await deps.touchLock(lockId, nowIso);
    const produced = await produceStandaloneStages(deps, post);
    await deps.markLockConsumed(lockId, (deps.now ?? (() => new Date()))().toISOString());
    return {
      ok: true,
      httpStatus: 200,
      data: successPayload({
        companySlug: deps.companySlug,
        post: produced,
        reusedExisting: true,
        recovered: true,
        message:
          "Recovered the existing standalone advertisement using completed stages and stored assets. No automatic paid retry was started.",
      }),
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Standalone advertisement recovery failed.";
    await deps.markPostFailed(postId, message);
    return { ok: false, httpStatus: 500, error: message };
  }
}

export async function executeGenerateAdNow(
  request: GenerateAdNowRequest,
  deps: GenerateAdNowDeps
): Promise<GenerateAdNowOutcome> {
  if (request.confirmed !== true) {
    return {
      ok: false,
      httpStatus: 400,
      error:
        "Operator confirmation is required before generating a standalone advertisement.",
    };
  }

  const sku = (request.sku ?? "").trim();
  if (!sku) {
    return { ok: false, httpStatus: 400, error: "SKU is required." };
  }

  const platformRaw = (request.platform ?? "instagram").trim().toLowerCase();
  if (!isStandaloneAdPlatform(platformRaw)) {
    return {
      ok: false,
      httpStatus: 400,
      error: "Platform must be Instagram or Facebook.",
    };
  }
  const platform = platformRaw;
  const aspectRatioRaw = (
    request.aspectRatio ?? defaultStandaloneAspectRatio(platform)
  ).trim();
  if (!isStandaloneAdAspectRatio(aspectRatioRaw)) {
    return {
      ok: false,
      httpStatus: 400,
      error: "Aspect ratio must be 1:1, 4:5, 9:16, or 16:9.",
    };
  }
  const aspectRatio = aspectRatioRaw;
  const now = deps.now ?? (() => new Date());
  const nowIso = now().toISOString();
  const staleBeforeIso = new Date(
    now().getTime() - STANDALONE_AD_STALE_LOCK_MS
  ).toISOString();
  const lockId = standaloneGenerateLockId(deps.companyId, sku);

  const brand = await deps.loadBrand();
  const activePlatforms = brand.active_platforms.map((value) =>
    value.trim().toLowerCase()
  );
  if (
    activePlatforms.length > 0 &&
    !activePlatforms.includes(platform)
  ) {
    return {
      ok: false,
      httpStatus: 409,
      error: `${platform} is not an active brand platform.`,
    };
  }

  const photo = await deps.loadConfirmedPhoto(sku);
  const photoUrl =
    photo?.optimized_url || photo?.photo_url || photo?.thumbnail_url || null;
  const hasConfirmedPhoto = Boolean(
    photo &&
      photo.match_status === "confirmed" &&
      photo.active &&
      photoUrl
  );
  if (!hasConfirmedPhoto || !photo) {
    return {
      ok: false,
      httpStatus: 409,
      error: `SKU ${sku} does not have a confirmed active product photograph. Confirm the authentic photo before generating an advertisement.`,
    };
  }

  const inventory = await deps.loadLiveInventory(sku);
  const validation = evaluateInventoryAndOfferValidation({
    checkpoint: "campaign_ideation",
    sku,
    isOverstockPost: true,
    inventory,
    maxStaleHours: deps.policy.inventoryMaxStaleHours,
    now: now(),
  });
  if (validation.blocked || !inventory) {
    return {
      ok: false,
      httpStatus: 409,
      error:
        validation.summary ||
        `Live inventory revalidation failed for SKU ${sku}.`,
    };
  }

  const readiness = evaluateMarketingReadiness({
    sku,
    productName: inventory.productName,
    quantityAvailable: inventory.quantityAvailable,
    stockPosition: inventory.stockPosition,
    monthsOfCover: inventory.monthsOfCover,
    overstockEligible: inventory.overstockEligible,
    lastSyncAt: inventory.lastSyncAt,
    maxStaleHours: deps.policy.inventoryMaxStaleHours,
    hasConfirmedPhoto: true,
    isAlreadyQueued: false,
    hasActiveCampaign: false,
    now: now(),
  });
  if (readiness.state !== "ready_for_marketing") {
    return {
      ok: false,
      httpStatus: 409,
      error: readiness.summary,
      meta: { readiness: readiness.state },
    };
  }

  const existingPosts = (await deps.findStandalonePosts(sku)).filter(
    (post) =>
      isStandaloneOverstockPost(post) &&
      normalizeSku(post.overstock_sku ?? "") === normalizeSku(sku) &&
      !isRejectedOrArchived(post) &&
      post.pipeline_stage !== "published"
  );
  const latestExisting = pickLatest(existingPosts);

  if (latestExisting && latestExisting.pipeline_stage !== "failed") {
    await deps.markLockConsumed(lockId, nowIso);
    const ready = latestExisting;
    return {
      ok: true,
      httpStatus: 200,
      data: successPayload({
        companySlug: deps.companySlug,
        post: ready,
        reusedExisting: true,
        recovered: false,
        message:
          "An existing standalone advertisement already covers this SKU. Returned that advertisement without starting another paid generation.",
      }),
    };
  }

  if (latestExisting?.pipeline_stage === "failed") {
    if (request.retry !== true) {
      return {
        ok: false,
        httpStatus: 409,
        error:
          "A standalone advertisement for this SKU failed production. Retry the existing advertisement instead of starting a new paid generation.",
        meta: {
          postId: latestExisting.id,
          retryRequired: true,
          links: standaloneAdvertisementLinks(
            deps.companySlug,
            latestExisting.id
          ),
        },
      };
    }
    return resumeStandaloneAdvertisement(latestExisting.id, deps);
  }

  const duplicateInputs = await deps.loadDuplicateInputs(
    deps.companyId,
    deps.policy.repeatCooldownDays
  );
  const duplicate = evaluateSkuDuplicateStatus({
    sku,
    existingSelections: duplicateInputs.selections.filter(
      (selection) =>
        !isStandaloneGenerateLock({
          id: selection.id,
          companyId: deps.companyId,
          skus: selection.skus,
        })
    ),
    existingPosts: duplicateInputs.posts,
    cooldownDays: deps.policy.repeatCooldownDays,
    validityDays: deps.policy.recommendationValidityDays,
    overrideReason: request.cooldownOverrideReason ?? null,
    now: now(),
  });
  if (duplicate.blocked) {
    return {
      ok: false,
      httpStatus: 409,
      error: duplicate.reason ?? `SKU ${sku} is blocked by duplicate rules.`,
      meta: {
        overridable: duplicate.overridable,
        kind: duplicate.kind,
      },
    };
  }

  const inserted = await deps.insertLock({
    id: lockId,
    companyId: deps.companyId,
    sku,
    claimedAt: nowIso,
    operatorEmail: deps.operatorEmail,
  });

  if (inserted === "conflict") {
    const lock = await deps.getLock(lockId);
    const claimedAtMs = lock?.claimed_at ? Date.parse(lock.claimed_at) : 0;
    const freshClaim =
      lock?.status === "claiming" &&
      Number.isFinite(claimedAtMs) &&
      claimedAtMs > Date.parse(staleBeforeIso);
    if (freshClaim) {
      return {
        ok: false,
        httpStatus: 409,
        error:
          "Standalone advertisement generation is already in progress for this SKU.",
        meta: { inProgress: true, lockId },
      };
    }

    const reclaimed = await deps.reclaimLock({
      lockId,
      claimedAt: nowIso,
      allowedStatuses: ["cancelled", "queued", "consumed", "claiming"],
      staleBeforeIso,
    });
    if (!reclaimed) {
      const racedPosts = await deps.findStandalonePosts(sku);
      const raced = pickLatest(
        racedPosts.filter(
          (post) =>
            isStandaloneOverstockPost(post) && !isRejectedOrArchived(post)
        )
      );
      if (raced && raced.pipeline_stage !== "failed") {
        return {
          ok: true,
          httpStatus: 200,
          data: successPayload({
            companySlug: deps.companySlug,
            post: raced,
            reusedExisting: true,
            recovered: false,
            message:
              "Another request already created this standalone advertisement. Returned the existing advertisement without a duplicate charge.",
          }),
        };
      }
      return {
        ok: false,
        httpStatus: 409,
        error:
          "Could not acquire the durable standalone advertisement lock for this SKU.",
      };
    }
  }

  const postsAfterLock = (await deps.findStandalonePosts(sku)).filter(
    (post) =>
      isStandaloneOverstockPost(post) &&
      !isRejectedOrArchived(post) &&
      post.pipeline_stage !== "published"
  );
  const lockedExisting = pickLatest(postsAfterLock);
  if (lockedExisting && lockedExisting.pipeline_stage !== "failed") {
    await deps.markLockConsumed(lockId, nowIso);
    return {
      ok: true,
      httpStatus: 200,
      data: successPayload({
        companySlug: deps.companySlug,
        post: lockedExisting,
        reusedExisting: true,
        recovered: false,
        message:
          "An existing standalone advertisement already covers this SKU. Returned that advertisement without starting another paid generation.",
      }),
    };
  }
  if (lockedExisting?.pipeline_stage === "failed") {
    return {
      ok: false,
      httpStatus: 409,
      error:
        "A standalone advertisement for this SKU failed production. Retry the existing advertisement instead of starting a new paid generation.",
      meta: {
        postId: lockedExisting.id,
        retryRequired: true,
        links: standaloneAdvertisementLinks(
          deps.companySlug,
          lockedExisting.id
        ),
      },
    };
  }

  let insertedPost: StandaloneAdPost | null = null;
  try {
    await deps.touchLock(lockId, nowIso);
    const concept = await deps.generateConcept({
      companyId: deps.companyId,
      sku,
      productName: inventory.productName ?? sku,
      platform,
      aspectRatio,
      inventorySnapshot: {
        sku,
        product_name: inventory.productName,
        quantity_available: inventory.quantityAvailable,
        stock_position: inventory.stockPosition,
        months_of_cover: inventory.monthsOfCover,
        selling_price: inventory.sellingPrice,
      },
      sellingPrice: inventory.sellingPrice,
    });

    if (!concept.hasConfirmedPhoto || !concept.featuredProductId) {
      throw new Error(
        `Confirmed product photograph for SKU ${sku} could not be linked.`
      );
    }

    const postRow = {
      ...concept.postRow,
      company_id: deps.companyId,
      run_id: null,
      overstock_selection_id: null,
      overstock_sku: sku,
      featured_product_id: concept.featuredProductId,
      gate1_status: "approved",
      gate2_status: "pending",
      publication_authorization_status: "none",
      publish_authorized_at: null,
      scheduled_at: null,
      production_mode: "protected_product",
      aspect_ratio: aspectRatio,
      platform: platform === "facebook" ? "Facebook" : "Instagram",
    };

    insertedPost = await deps.insertPost(postRow);
    await deps.touchLock(lockId, (deps.now ?? (() => new Date()))().toISOString());
    const produced = await produceStandaloneStages(deps, insertedPost);
    await deps.markLockConsumed(
      lockId,
      (deps.now ?? (() => new Date()))().toISOString()
    );

    if (produced.pipeline_stage !== "ready" || !produced.image_url) {
      throw new Error(
        produced.error_message ||
          "Standalone advertisement production did not produce a finished image."
      );
    }

    return {
      ok: true,
      httpStatus: 201,
      data: successPayload({
        companySlug: deps.companySlug,
        post: produced,
        reusedExisting: false,
        recovered: false,
        message:
          "Standalone advertisement generated and submitted for marketing review. It has not been published.",
      }),
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Standalone advertisement generation failed.";
    if (insertedPost) {
      await deps.markPostFailed(insertedPost.id, message);
    } else {
      await deps.cancelLock(lockId);
    }
    return { ok: false, httpStatus: 500, error: message };
  }
}

export function standaloneLockInsertPayload(params: {
  id: string;
  companyId: string;
  sku: string;
  claimedAt: string;
  operatorEmail: string | null;
}) {
  return {
    id: params.id,
    company_id: params.companyId,
    skus: [params.sku],
    post_count: 1,
    status: "claiming",
    source_type: STANDALONE_LOCK_SOURCE_TYPE,
    created_by_email: params.operatorEmail,
    selection_reason: STANDALONE_GENERATE_LOCK_REASON,
    eligibility_status: "eligible",
    claimed_by_run_id: null,
    claimed_at: params.claimedAt,
    claimed_skus: [params.sku],
    claimed_post_count: 1,
    consumed_skus: [] as string[],
    consumed_post_count: 0,
    is_uat: false,
    analysis_generated_at: null,
    inventory_snapshot: {
      standalone_generate_ad_now_budget: {
        ceilingUsd: getStandaloneAdMaxExpenditureUsd(),
        incurredUsd: 0,
        reservedUsd: 0,
        version: 0,
        openReservation: null,
        entries: [],
      },
    },
  };
}
