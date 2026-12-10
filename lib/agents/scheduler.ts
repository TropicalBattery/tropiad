import type Zernio from "@zernio/node";
import {
  ZernioApiError,
  type AnalyticsSinglePostResponse,
  type GetAnalyticsResponse,
  type PostAnalytics,
} from "@zernio/node";
import { createAdminClient } from "@/lib/supabase/admin";
import { logCostEvent } from "@/lib/agents/cost-tracking";
import { getZernioClient } from "@/lib/zernio/client";
import { getCarouselSlideUrls } from "@/lib/creative/carousel/document";
import type { BrandConfig, Post } from "@/lib/supabase/types";

const ZERNIO_BASE_URL = "https://zernio.com/api/v1";

/** Must match the staleness window in app/api/cron/advance-runs/route.ts. */
const ANALYTICS_STALE_MS = 24 * 60 * 60 * 1000;
const ANALYTICS_RETRY_BACKOFF_MS = 15 * 60 * 1000;

type PublishPostContext = {
  companyId?: string;
  runId?: string;
  /** When true, create the Zernio post with publishNow instead of scheduledFor. */
  immediate?: boolean;
};

type ZernioAccountIds = Record<string, string>;

type ZernioCreatePostResponse = {
  id?: string;
  post_id?: string;
  post?: {
    _id?: string;
    id?: string;
  };
  data?: {
    id?: string;
    post_id?: string;
  };
};

type ZernioMediaItem = {
  type: "image" | "video";
  url: string;
};

type ZernioConnectResponse = {
  oauth_url?: string;
  url?: string;
  data?: {
    oauth_url?: string;
    url?: string;
  };
};

function getZernioApiKey(): string {
  const apiKey = process.env.ZERNIO_API_KEY;
  if (!apiKey) {
    throw new Error("Missing ZERNIO_API_KEY.");
  }
  return apiKey;
}

async function zernioRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${ZERNIO_BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${getZernioApiKey()}`,
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  const body = (await response.json().catch(() => null)) as
    | (T & { message?: string; error?: string })
    | { message?: string; error?: string }
    | null;

  if (!response.ok) {
    const message =
      (body && "message" in body && body.message) ||
      (body && "error" in body && body.error) ||
      `Zernio API error (${response.status})`;
    throw new Error(message);
  }

  return body as T;
}

function normalizePlatformKey(platform: string): string {
  return platform.trim().toLowerCase();
}

function toZernioPublishPlatform(platform: string): string {
  const key = normalizePlatformKey(platform);
  if (key === "x") {
    return "twitter";
  }
  return key;
}

function parseAccountIds(value: BrandConfig["zernio_account_ids"]): ZernioAccountIds {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string"
  );

  return Object.fromEntries(
    entries.map(([platform, accountId]) => [
      normalizePlatformKey(platform),
      accountId,
    ])
  );
}

function resolveAccountId(
  accountIds: ZernioAccountIds,
  platform: string
): string {
  const key = normalizePlatformKey(platform);
  const aliases = [key, key === "x" ? "twitter" : key];

  for (const alias of aliases) {
    if (accountIds[alias]) {
      return accountIds[alias];
    }
  }

  throw new Error(`No Zernio account configured for platform "${platform}".`);
}

function formatHashtags(hashtags: string[]): string {
  if (hashtags.length === 0) {
    return "";
  }

  return hashtags
    .map((tag) => `#${tag.replace(/^#+/, "").trim()}`)
    .filter(Boolean)
    .join(" ");
}

function buildPostContent(post: Post): string {
  const caption = post.caption?.trim() ?? "";
  const hashtags = formatHashtags(post.hashtags ?? []);

  if (!caption && !hashtags) {
    throw new Error("Post is missing caption and hashtags.");
  }

  return [caption, hashtags].filter(Boolean).join("\n\n");
}

function buildMediaItems(post: Post): ZernioMediaItem[] {
  const videoToPublish = post.branded_video_url || post.video_url;
  if (videoToPublish) {
    return [{ type: "video", url: videoToPublish }];
  }

  // Multi-slide carousel: send all slide image URLs when available.
  // Platform constraints (e.g. Instagram carousel limits) are enforced by Zernio.
  // No live publish is executed from this helper during Phase 3 development.
  const contentType = post.content_type.trim().toLowerCase();
  if (contentType === "carousel") {
    const slideUrls = getCarouselSlideUrls(
      (post as Post & { carousel_document?: unknown }).carousel_document
    );
    if (slideUrls.length > 0) {
      return slideUrls.map((url) => ({ type: "image" as const, url }));
    }
  }

  if (post.image_url) {
    return [{ type: "image", url: post.image_url }];
  }

  return [];
}

function extractZernioPostId(response: ZernioCreatePostResponse): string {
  const id =
    response.id ??
    response.post_id ??
    response.post?._id ??
    response.post?.id ??
    response.data?.id ??
    response.data?.post_id;

  if (!id) {
    throw new Error("Zernio did not return a post ID.");
  }

  return id;
}

async function fetchPost(postId: string): Promise<Post> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("posts")
    .select("*")
    .eq("id", postId)
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? `Post ${postId} not found.`);
  }

  return data;
}

async function fetchBrandConfig(companyId: string): Promise<BrandConfig> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("brand_configs")
    .select("*")
    .eq("company_id", companyId)
    .single();

  if (error || !data) {
    throw new Error(
      error?.message ?? `Brand config not found for company ${companyId}.`
    );
  }

  return data;
}

export async function publishPost(
  postId: string,
  context?: PublishPostContext
): Promise<{ success: boolean; zernio_post_id: string }> {
  const supabase = createAdminClient();
  let post = await fetchPost(postId);
  const immediate = Boolean(context?.immediate);

  const { assertPublishingAllowed } = await import("@/lib/api/demo-mode");
  assertPublishingAllowed();

  const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
  if (isLiveUatPost(post)) {
    throw new Error(
      "Live UAT safety guard: publishPost/Zernio is blocked for Live UAT posts."
    );
  }

  const { isPublishAuthorized } = await import(
    "@/lib/agents/publish-authorization"
  );
  if (!isPublishAuthorized(post)) {
    throw new Error(
      "Publication not authorized. Creative approval alone cannot publish — authorize or schedule publication first."
    );
  }

  if (post.zernio_post_id) {
    console.log(
      `[publishPost] ${postId} already has zernio_post_id, skipping`
    );
    await supabase
      .from("posts")
      .update({ pipeline_stage: "published" })
      .eq("id", postId);

    return { success: true, zernio_post_id: post.zernio_post_id };
  }

  if (post.pipeline_stage === "published") {
    console.log(`[publishPost] ${postId} already published, skipping`);
    return { success: true, zernio_post_id: "" };
  }

  // Final execution-time inventory, freshness, price & promotion validation
  // (applies to BOTH manual publish and scheduled execution paths; fails closed).
  const { validatePostAtCheckpoint } = await import(
    "@/lib/overstock/validation"
  );
  const prePublishValidation = await validatePostAtCheckpoint({
    post,
    checkpoint: "pre_publish",
    persistHold: true,
  });
  if (prePublishValidation.blocked) {
    throw new Error(
      `Pre-publish validation hold: ${prePublishValidation.summary}`
    );
  }

  const brand = await fetchBrandConfig(post.company_id);
  const accountIds = parseAccountIds(brand.zernio_account_ids);
  const accountId = resolveAccountId(accountIds, post.platform);
  const platform = toZernioPublishPlatform(post.platform);

  if (immediate && !post.scheduled_at) {
    const nowIso = new Date().toISOString();
    const { error: scheduleError } = await supabase
      .from("posts")
      .update({ scheduled_at: nowIso })
      .eq("id", postId);

    if (scheduleError) {
      throw new Error(scheduleError.message);
    }

    post = { ...post, scheduled_at: nowIso };
  }

  if (!post.scheduled_at) {
    throw new Error("Post is missing scheduled_at.");
  }

  const mediaItems = buildMediaItems(post);
  const payload = {
    content: buildPostContent(post),
    platforms: [{ platform, accountId }],
    ...(immediate
      ? { publishNow: true as const }
      : { scheduledFor: new Date(post.scheduled_at).toISOString() }),
    ...(mediaItems.length > 0 ? { mediaItems } : {}),
  };

  try {
    const response = await zernioRequest<ZernioCreatePostResponse>("/posts", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    const zernioPostId = extractZernioPostId(response);
    const publishedAt = new Date().toISOString();

    const { error: updateError } = await supabase
      .from("posts")
      .update({
        zernio_post_id: zernioPostId,
        pipeline_stage: "published",
        published_at: publishedAt,
        error_message: null,
      })
      .eq("id", postId);

    if (updateError) {
      throw new Error(updateError.message);
    }

    if (context?.companyId) {
      await logCostEvent({
        companyId: context.companyId,
        runId: context.runId ?? null,
        postId,
        provider: "zernio",
        model: null,
        stepName: "publish_check",
        estimatedCostUsd: 0,
      });
    }

    return { success: true, zernio_post_id: zernioPostId };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to publish post.";

    await supabase
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: message,
      })
      .eq("id", postId);

    throw error;
  }
}

type PostAnalyticsUpdate = {
  impressions?: number | null;
  reach?: number | null;
  engagement?: number | null;
  clicks?: number | null;
  analytics_pulled_at: string;
};

let analyticsClient: Zernio | null = null;

function getAnalyticsClient(): Zernio {
  // Each Zernio instance registers interceptors on the SDK's shared fetch
  // client, so reuse one per process instead of constructing per call.
  analyticsClient ??= getZernioClient();
  return analyticsClient;
}

/**
 * Stamps analytics_pulled_at so the post re-enters the cron's stale window
 * after the backoff instead of on the next minute tick.
 */
function analyticsRetryStamp(): string {
  return new Date(
    Date.now() - ANALYTICS_STALE_MS + ANALYTICS_RETRY_BACKOFF_MS
  ).toISOString();
}

function hasAnyMetric(metrics: PostAnalytics): boolean {
  return [
    metrics.impressions,
    metrics.reach,
    metrics.clicks,
    metrics.engagementRate,
  ].some((value) => typeof value === "number");
}

function readSinglePostAnalytics(data: GetAnalyticsResponse | undefined): {
  syncStatus?: AnalyticsSinglePostResponse["syncStatus"];
  metrics?: PostAnalytics;
} {
  if (!data || "posts" in data || "overview" in data) {
    return {};
  }

  const single = data as AnalyticsSinglePostResponse;
  const metrics =
    single.analytics ??
    single.platformAnalytics?.find((entry) => entry.analytics)?.analytics ??
    undefined;

  return {
    syncStatus: single.syncStatus,
    metrics: metrics && hasAnyMetric(metrics) ? metrics : undefined,
  };
}

function isTransientAnalyticsError(err: unknown): boolean {
  if (err instanceof ZernioApiError) {
    return (
      err.statusCode === 408 ||
      err.statusCode === 429 ||
      err.statusCode >= 500
    );
  }
  // Network failures and other non-API errors.
  return true;
}

async function pullAnalyticsUpdate(
  postId: string,
  zernioPostId: string
): Promise<PostAnalyticsUpdate> {
  const nowIso = new Date().toISOString();

  try {
    const { data, error, response } =
      await getAnalyticsClient().analytics.getAnalytics({
        query: { postId: zernioPostId },
        cache: "no-store",
      });

    if (error) {
      console.warn(
        `[analytics] Zernio returned an error for post ${postId} (${zernioPostId}); retrying in 24h:`,
        error
      );
      return { analytics_pulled_at: nowIso };
    }

    const { syncStatus, metrics } = readSinglePostAnalytics(data);

    if (syncStatus === "unavailable") {
      console.info(
        `[analytics] Analytics unavailable for post ${postId} (${zernioPostId}); retrying in 24h`
      );
      return { analytics_pulled_at: nowIso };
    }

    if (response.status === 202 || syncStatus === "pending") {
      console.info(
        `[analytics] Sync pending for post ${postId}; retrying in ${ANALYTICS_RETRY_BACKOFF_MS / 60000}m`
      );
      return { analytics_pulled_at: analyticsRetryStamp() };
    }

    if (!metrics) {
      console.warn(
        `[analytics] No metrics in Zernio response for post ${postId} (${zernioPostId}); retrying in 24h`
      );
      return { analytics_pulled_at: nowIso };
    }

    return {
      impressions: metrics.impressions ?? null,
      reach: metrics.reach ?? null,
      engagement: metrics.engagementRate ?? null,
      clicks: metrics.clicks ?? null,
      analytics_pulled_at: nowIso,
    };
  } catch (err) {
    if (isTransientAnalyticsError(err)) {
      console.warn(
        `[analytics] Transient failure pulling post ${postId}; retrying in ${ANALYTICS_RETRY_BACKOFF_MS / 60000}m:`,
        err
      );
      return { analytics_pulled_at: analyticsRetryStamp() };
    }

    console.warn(
      `[analytics] Failed to pull for post ${postId} (${zernioPostId}); retrying in 24h:`,
      err
    );
    return { analytics_pulled_at: nowIso };
  }
}

export async function getPostAnalytics(postId: string): Promise<void> {
  try {
    const supabase = createAdminClient();

    const { data: post } = await supabase
      .from("posts")
      .select("zernio_post_id, company_id")
      .eq("id", postId)
      .single();

    if (!post?.zernio_post_id) {
      return;
    }

    const update = await pullAnalyticsUpdate(postId, post.zernio_post_id);

    const { error } = await supabase
      .from("posts")
      .update(update)
      .eq("id", postId);

    if (error) {
      console.warn(
        `[analytics] Failed to save analytics for post ${postId}:`,
        error.message
      );
    }
  } catch (err) {
    console.warn(`[analytics] Failed to pull for post ${postId}:`, err);
  }
}

export async function connectAccount(
  companyId: string,
  platform: string
): Promise<{ oauth_url: string }> {
  const brand = await fetchBrandConfig(companyId);
  const zernioPlatform = toZernioPublishPlatform(platform);

  const response = await zernioRequest<ZernioConnectResponse>("/connect", {
    method: "POST",
    body: JSON.stringify({
      platform: zernioPlatform,
      profileId: brand.zernio_profile_id,
    }),
  });

  const oauthUrl =
    response.oauth_url ??
    response.url ??
    response.data?.oauth_url ??
    response.data?.url;

  if (!oauthUrl) {
    throw new Error("Zernio did not return an OAuth URL.");
  }

  return { oauth_url: oauthUrl };
}

/** @deprecated Use publishPost(postId) instead. */
export async function schedulePost(post: Post) {
  return publishPost(post.id);
}
