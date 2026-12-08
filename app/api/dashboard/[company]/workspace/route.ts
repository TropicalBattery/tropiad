import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { isSingleCompanySlug } from "@/lib/config/single-company";
import {
  buildWorkspaceSummary,
  parseWorkspaceFilters,
  selectWorkspaceBaseline,
  sortWorkspacePosts,
  type WorkspaceRun,
} from "@/lib/content/workspace";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Post } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: { company: string };
};

const POST_LIMIT = 500;

/**
 * Content Workspace payload: baseline posts + runs + summary.
 * Returns the same baseline the approve page SSR uses (UAT excluded;
 * archived only when requested). Status/type/search/week filtering stays
 * client-side so refresh cannot drop published records from local state.
 * Query: includeArchived (and optional status=archived).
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

    const [postsResult, runsResult] = await Promise.all([
      admin
        .from("posts")
        .select("*")
        .eq("company_id", access.companyId)
        // Live UAT posts are managed only via /live-uat.
        .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
        .not("concept", "ilike", "%__PHASE24_VAL_UAT__%")
        .order("created_at", { ascending: false })
        .limit(POST_LIMIT),
      admin
        .from("content_runs")
        .select("id, week_start, status")
        .eq("company_id", access.companyId)
        .order("week_start", { ascending: false })
        .limit(104),
    ]);

    if (postsResult.error) {
      return apiError(postsResult.error.message, 500);
    }

    const allPosts = (postsResult.data ?? []) as Post[];
    const contentRuns = (runsResult.data ?? []) as WorkspaceRun[];

    const includeArchived =
      filters.includeArchived || filters.status === "archived";
    const posts = sortWorkspacePosts(
      selectWorkspaceBaseline(allPosts, { includeArchived })
    );

    return apiSuccess({
      posts,
      contentRuns,
      summary: buildWorkspaceSummary(allPosts, { includeArchived }),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load content workspace.";
    return apiError(message, 500);
  }
}
