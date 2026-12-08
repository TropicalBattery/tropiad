import { ClientLayout } from "@/components/layout/ClientLayout";
import { ContentWorkspace } from "@/components/workspace/ContentWorkspace";
import { hasPermission } from "@/lib/auth/permissions";
import {
  parseWorkspaceFilters,
  selectWorkspaceBaseline,
  sortWorkspacePosts,
  type WorkspaceRun,
} from "@/lib/content/workspace";
import { getCompanyPageContext } from "@/lib/data/company-page";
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

  const [postsResult, runsResult] = await Promise.all([
    admin
      .from("posts")
      .select("*")
      .eq("company_id", company.id)
      // Live UAT posts are managed only via /live-uat.
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%")
      .order("created_at", { ascending: false })
      .limit(500),
    admin
      .from("content_runs")
      .select("id, week_start, status")
      .eq("company_id", company.id)
      .order("week_start", { ascending: false })
      .limit(104),
  ]);

  const contentRuns = (runsResult.data ?? []) as WorkspaceRun[];

  const filters = parseWorkspaceFilters({
    ...searchParams,
    status: searchParams.status ?? LEGACY_TAB_STATUS[searchParams.tab ?? ""],
  });
  const legacyRun = contentRuns.find((run) => run.id === searchParams.run);
  if (legacyRun && filters.week === "all") {
    filters.week = legacyRun.week_start;
  }

  const includeArchived =
    filters.includeArchived || filters.status === "archived";
  const posts = sortWorkspacePosts(
    selectWorkspaceBaseline((postsResult.data ?? []) as Post[], {
      includeArchived,
    })
  );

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
        demoMode={process.env.TROPIAD_DEMO_MODE === "true"}
        canAuthorize={hasPermission(sessionUser, "publication.authorize")}
      />
    </ClientLayout>
  );
}
