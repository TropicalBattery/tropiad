import { ClientDashboardView } from "@/components/client/ClientDashboardView";
import { ClientLayout } from "@/components/layout/ClientLayout";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import {
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
  isPhase3WorkspaceUatVisible,
} from "@/lib/phase3-uat/controlled";
import { createAdminClient } from "@/lib/supabase/server";
import type { Promotion, RunStep } from "@/lib/supabase/types";
import {
  resolveCampaignStartEligibility,
  resolveCampaignStartWeek,
} from "@/lib/utils/campaign-start";
import { buildContentMixPercentages } from "@/lib/utils/client-dashboard";
import { getTodayIso } from "@/lib/validations/promotions";

type PageProps = {
  params: { company: string };
};

export default async function ClientDashboardPage({ params }: PageProps) {
  const { sessionUser, company, pendingApprovalCount } = await getCompanyPageContext(params.company);
  const admin = createAdminClient();
  const showControlledUat = isPhase3WorkspaceUatVisible();

  const today = getTodayIso();

  let postsQuery = admin
    .from("posts")
    .select("*")
    .eq("company_id", company.id)
    .order("created_at", { ascending: false });
  let contentMixQuery = admin
    .from("posts")
    .select("content_category")
    .eq("company_id", company.id);
  let scheduledPostsQuery = admin
    .from("posts")
    .select(
      "id, concept, caption, platform, content_type, scheduled_at, image_url, pipeline_stage"
    )
    .eq("company_id", company.id)
    .eq("gate2_status", "approved")
    .not("scheduled_at", "is", null)
    .gte("scheduled_at", new Date().toISOString())
    .order("scheduled_at", { ascending: true })
    .limit(6);

  if (!showControlledUat) {
    postsQuery = postsQuery
      .neq("pipeline_stage", "live_uat")
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
    contentMixQuery = contentMixQuery
      .neq("pipeline_stage", "live_uat")
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
    scheduledPostsQuery = scheduledPostsQuery
      .neq("pipeline_stage", "live_uat")
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
  }

  const [postsResult, contentRunsResult, contentMixResult, promotionsResult, brandResult, scheduledPostsResult] =
    await Promise.all([
    postsQuery,
    admin
      .from("content_runs")
      .select("*")
      .eq("company_id", company.id)
      .order("week_start", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(20),
    contentMixQuery,
    admin
      .from("promotions")
      .select("*")
      .eq("company_id", company.id)
      .gte("end_date", today)
      .order("start_date", { ascending: true }),
    admin
      .from("brand_configs")
      .select("active_platforms")
      .eq("company_id", company.id)
      .maybeSingle(),
    scheduledPostsQuery,
  ]);

  const contentMix = buildContentMixPercentages(contentMixResult.data ?? []);
  const promotions = Array.isArray(promotionsResult.data)
    ? (promotionsResult.data as Promotion[])
    : [];

  const visibleRuns = filterVisibleContentRuns(contentRunsResult.data ?? [], {
    showControlledUat,
  });
  const { calendarWeekStart, targetWeek } = resolveCampaignStartWeek({
    controlledUatEnabled: isPhase3ControlledUatEnabled(),
    uatWeekStart: getActiveControlledUatWeekStart(),
  });
  const campaignStart = resolveCampaignStartEligibility({
    calendarWeekStart,
    targetWeek,
    runs: visibleRuns,
  });
  const contentRun =
    visibleRuns.find((run) => run.id === campaignStart.currentWeekRun?.id) ??
    null;
  let runSteps: RunStep[] = [];

  if (contentRun) {
    const { data: steps } = await admin
      .from("run_steps")
      .select("*")
      .eq("run_id", contentRun.id)
      .order("created_at", { ascending: true });

    runSteps = steps ?? [];
  }

  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <ClientDashboardView
        slug={params.company}
        company={company}
        posts={postsResult.data ?? []}
        contentRun={contentRun}
        runSteps={runSteps}
        campaignStart={campaignStart}
        contentMix={contentMix}
        promotions={promotions}
        activePlatforms={brandResult.data?.active_platforms ?? []}
        scheduledPosts={scheduledPostsResult.data ?? []}
      />
    </ClientLayout>
  );
}
