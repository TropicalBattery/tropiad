import { ClientLayout } from "@/components/layout/ClientLayout";
import { ContentWorkspace } from "@/components/workspace/ContentWorkspace";
import { hasPermission } from "@/lib/auth/permissions";
import { resolveWorkspaceCapabilities } from "@/lib/content/capabilities";
import {
  getPostWeekStart,
  parseWorkspaceFilters,
  resolveDefaultWorkspaceWeek,
  selectWorkspaceBaseline,
  sortWorkspacePosts,
  type WorkspaceRun,
} from "@/lib/content/workspace";
import {
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
} from "@/lib/phase3-uat/controlled";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import { loadWorkspacePhotoContext } from "@/lib/products/photo-readiness";
import { attachLatestVideoJobsToPosts } from "@/lib/production/video-job-state";
import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { withSupabaseTransientRetry } from "@/lib/supabase/resilience";
import { createAdminClient } from "@/lib/supabase/server";
import type { Post } from "@/lib/supabase/types";

type PageProps = {
  params: { company: string };
  searchParams: {
    status?: string;
    type?: string;
    q?: string;
    week?: string;
    includeArchived?: string;
    view?: string;
    postId?: string;
    /** Legacy approval-queue params, kept so old links still land sensibly. */
    run?: string;
    tab?: string;
  };
};

const LEGACY_TAB_STATUS: Record<string, string> = {
  gate1: "ideas",
  ideas: "ideas",
  gate2: "ready_for_review",
  posts: "ready_for_review",
};

// Route kept at /approve for compatibility; it now renders the Content Workspace.
export default async function ClientApprovePage({
  params,
  searchParams,
}: PageProps) {
  const { sessionUser, company, pendingApprovalCount } =
    await getCompanyPageContext(params.company);
  const admin = createAdminClient();
  const capabilities = resolveWorkspaceCapabilities();

  let postsQuery = admin
    .from("posts")
    .select("*")
    .eq("company_id", company.id)
    .order("created_at", { ascending: false })
    .limit(500);

  // Live UAT posts stay on /live-uat unless local controlled workspace visibility is on.
  if (!capabilities.showControlledUat) {
    postsQuery = postsQuery
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
  } else {
    postsQuery = postsQuery.not("concept", "ilike", "%__PHASE23_LIVE_UAT__%");
  }

  const [postsResult, runsResult] = await Promise.all([
    withSupabaseTransientRetry(async () => await postsQuery, {
      label: "approvePage.posts",
    }),
    withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .select("id, week_start, status, trend_brief")
          .eq("company_id", company.id)
          .order("week_start", { ascending: false })
          .limit(104),
      { label: "approvePage.runs" }
    ),
  ]);

  const rawRuns = (runsResult.data ?? []) as Array<
    WorkspaceRun & { trend_brief?: unknown }
  >;
  const contentRuns: WorkspaceRun[] = filterVisibleContentRuns(rawRuns, {
    showControlledUat: capabilities.showControlledUat,
  }).map(({ id, week_start, status }) => ({ id, week_start, status }));

  const defaultPreferredWeek = isPhase3ControlledUatEnabled()
    ? getActiveControlledUatWeekStart()
    : getJamaicaWeekStartIso();

  const filters = parseWorkspaceFilters({
    ...searchParams,
    status: searchParams.status ?? LEGACY_TAB_STATUS[searchParams.tab ?? ""],
  });
  const legacyRun = contentRuns.find((run) => run.id === searchParams.run);
  if (legacyRun && filters.week === "all") {
    filters.week = legacyRun.week_start;
  } else if (
    (!searchParams.week && filters.week === "all") ||
    (!capabilities.showControlledUat &&
      filters.week !== "all" &&
      filters.week >= "2099-01-01")
  ) {
    // Default to the current applicable Jamaica week (or newest real campaign) — never a UAT week in production.
    filters.week = resolveDefaultWorkspaceWeek(
      contentRuns,
      defaultPreferredWeek,
      { showControlledUat: capabilities.showControlledUat }
    );
  }

  const rawPosts = (postsResult.data ?? []) as Post[];
  const enrichedPosts = await attachLatestVideoJobsToPosts(
    admin as unknown as import("@supabase/supabase-js").SupabaseClient,
    rawPosts
  );

  // If deep-linked via ?postId=..., guarantee the target post is included even if
  // published, rejected, or archived, and align week filter when week wasn't specified.
  const deepLinkedPost = searchParams.postId
    ? enrichedPosts.find((p) => p.id === searchParams.postId) ?? null
    : null;
  if (deepLinkedPost && !searchParams.week) {
    if (deepLinkedPost.run_id) {
      const deepLinkedRun = contentRuns.find(
        (r) => r.id === deepLinkedPost.run_id
      );
      if (deepLinkedRun) {
        filters.week = deepLinkedRun.week_start;
      }
    } else {
      filters.week =
        getPostWeekStart(deepLinkedPost, contentRuns) ?? "all";
    }
  }
  const deepLinkNeedsArchived = Boolean(
    deepLinkedPost &&
      (deepLinkedPost.published_at ||
        deepLinkedPost.archived_at ||
        deepLinkedPost.gate1_status === "rejected" ||
        deepLinkedPost.gate2_status === "rejected" ||
        deepLinkedPost.pipeline_stage === "rejected")
  );
  if (deepLinkNeedsArchived) {
    filters.includeArchived = true;
  }

  const includeArchived =
    filters.includeArchived ||
    filters.status === "archived" ||
    deepLinkNeedsArchived;
  const posts = sortWorkspacePosts(
    selectWorkspaceBaseline(enrichedPosts, {
      includeArchived,
      showControlledUat: capabilities.showControlledUat,
    })
  );

  // Read-only display metadata + photo readiness for Content Workspace
  const promoIds = Array.from(
    new Set(
      posts
        .map((p) => (p as Post & { promotion_id?: string | null }).promotion_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );

  const [photoContext, promosRes] = await Promise.all([
    loadWorkspacePhotoContext({
      admin: admin as unknown as import("@supabase/supabase-js").SupabaseClient,
      companyId: company.id,
      companySlug: company.slug,
      posts,
    }),
    promoIds.length > 0
      ? admin
          .from("promotions")
          .select("id, title, is_uat, approved_selling_price, currency")
          .eq("company_id", company.id)
          .in("id", promoIds)
      : Promise.resolve({ data: [] }),
  ]);

  const { productPhotosById, photoReadinessByPostId, libraryStats } =
    photoContext;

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

  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <ContentWorkspace
        companySlug={company.slug}
        initialPosts={posts}
        initialContentRuns={contentRuns}
        initialFilters={filters}
        initialView={searchParams.view === "list" ? "list" : "grid"}
        initialSelectedPostId={searchParams.postId ?? null}
        demoMode={process.env.TROPIAD_DEMO_MODE === "true"}
        canAuthorize={hasPermission(sessionUser, "publication.authorize")}
        capabilities={capabilities}
        defaultPreferredWeek={defaultPreferredWeek}
        initialProductPhotosById={productPhotosById}
        initialPhotoReadinessByPostId={photoReadinessByPostId}
        initialPhotoLibraryStats={libraryStats}
        initialPromotionsById={promotionsById}
      />
    </ClientLayout>
  );
}
