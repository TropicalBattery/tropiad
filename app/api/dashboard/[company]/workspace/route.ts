import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { resolveWorkspaceCapabilities } from "@/lib/content/capabilities";
import { isSingleCompanySlug } from "@/lib/config/single-company";
import {
  buildWorkspaceSummary,
  parseWorkspaceFilters,
  selectWorkspaceBaseline,
  sortWorkspacePosts,
  type WorkspaceRun,
} from "@/lib/content/workspace";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import { attachLatestVideoJobsToPosts } from "@/lib/production/video-job-state";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
import type { Post } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: { company: string };
};

const POST_LIMIT = 500;

/**
 * Content Workspace payload: baseline posts + runs + summary.
 * Returns the same baseline the approve page SSR uses.
 * Capability flags are resolved server-side for hydration-safe clients.
 */
export async function GET(request: Request, { params }: RouteContext) {
  try {
    const access = await requireAppSession("workspace.view");
    if (!access.ok) {
      return access.response;
    }

    if (!isSingleCompanySlug(params.company)) {
      return apiError("Company is not authorised.", 403);
    }

    const filters = parseWorkspaceFilters(new URL(request.url).searchParams);
    const admin = createAdminClient();
    const capabilities = resolveWorkspaceCapabilities();

    let postsQuery = admin
      .from("posts")
      .select("*")
      .eq("company_id", access.companyId)
      .order("created_at", { ascending: false })
      .limit(POST_LIMIT);

    if (!capabilities.showControlledUat) {
      postsQuery = postsQuery
        .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
        .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
    } else {
      postsQuery = postsQuery.not("concept", "ilike", "%__PHASE23_LIVE_UAT__%");
    }

    const [postsResult, runsResult] = await Promise.all([
      withSupabaseTransientRetry(async () => await postsQuery, {
        label: "GET /workspace.posts",
      }),
      withSupabaseTransientRetry(
        async () =>
          await admin
            .from("content_runs")
            .select("id, week_start, status, trend_brief")
            .eq("company_id", access.companyId)
            .order("week_start", { ascending: false })
            .limit(104),
        { label: "GET /workspace.runs" }
      ),
    ]);

    if (postsResult.error) {
      return apiError(
        postsResult.error.message,
        isTransientNetworkError(postsResult.error) ? 503 : 500
      );
    }

    const rawAllPosts = (postsResult.data ?? []) as Post[];
    const allPosts = await attachLatestVideoJobsToPosts(
      admin as unknown as import("@supabase/supabase-js").SupabaseClient,
      rawAllPosts
    );
    const rawRuns = (runsResult.data ?? []) as Array<
      WorkspaceRun & { trend_brief?: unknown }
    >;
    const contentRuns: WorkspaceRun[] = filterVisibleContentRuns(rawRuns, {
      showControlledUat: capabilities.showControlledUat,
    }).map(({ id, week_start, status }) => ({ id, week_start, status }));

    const includeArchived =
      filters.includeArchived || filters.status === "archived";
    const posts = sortWorkspacePosts(
      selectWorkspaceBaseline(allPosts, {
        includeArchived,
        showControlledUat: capabilities.showControlledUat,
      })
    );

    const photoIds = Array.from(
      new Set(
        posts
          .map((p) => p.featured_product_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );
    const promoIds = Array.from(
      new Set(
        posts
          .map((p) => (p as Post & { promotion_id?: string | null }).promotion_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );

    const [photosRes, promosRes] = await Promise.all([
      photoIds.length > 0
        ? admin
            .from("product_photos")
            .select("id, name, sku, photo_url, optimized_url")
            .eq("company_id", access.companyId)
            .in("id", photoIds)
        : Promise.resolve({ data: [] }),
      promoIds.length > 0
        ? admin
            .from("promotions")
            .select("id, title, is_uat, approved_selling_price, currency")
            .eq("company_id", access.companyId)
            .in("id", promoIds)
        : Promise.resolve({ data: [] }),
    ]);

    const productPhotosById: Record<
      string,
      { id: string; name: string; sku: string | null; url: string | null }
    > = {};
    for (const row of (photosRes.data ?? []) as Array<{
      id: string;
      name: string;
      sku: string | null;
      photo_url: string | null;
      optimized_url: string | null;
    }>) {
      productPhotosById[row.id] = {
        id: row.id,
        name: row.name,
        sku: row.sku,
        url: row.optimized_url || row.photo_url || null,
      };
    }

    const promotionsById: Record<
      string,
      {
        id: string;
        title: string;
        isUat: boolean;
        approvedSellingPrice: number | null;
        currency: string;
      }
    > = {};
    for (const row of (promosRes.data ?? []) as Array<{
      id: string;
      title: string;
      is_uat?: boolean | null;
      approved_selling_price?: number | null;
      currency?: string | null;
    }>) {
      promotionsById[row.id] = {
        id: row.id,
        title: row.title,
        isUat: Boolean(row.is_uat),
        approvedSellingPrice:
          row.approved_selling_price != null
            ? Number(row.approved_selling_price)
            : null,
        currency: row.currency || "JMD",
      };
    }

    return apiSuccess({
      posts,
      contentRuns,
      productPhotosById,
      promotionsById,
      summary: buildWorkspaceSummary(allPosts, {
        includeArchived,
        showControlledUat: capabilities.showControlledUat,
      }),
      capabilities,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load content workspace.";
    return apiError(message, 500);
  }
}
