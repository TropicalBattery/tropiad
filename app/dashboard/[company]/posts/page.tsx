import { ClientPostsView } from "@/components/client/ClientPostsView";
import { ClientLayout } from "@/components/layout/ClientLayout";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { isPhase3WorkspaceUatVisible } from "@/lib/phase3-uat/controlled";
import { createAdminClient } from "@/lib/supabase/server";

type PageProps = {
  params: { company: string };
};

export default async function ClientPostsPage({ params }: PageProps) {
  const { sessionUser, company, pendingApprovalCount } = await getCompanyPageContext(params.company);
  const admin = createAdminClient();
  const showControlledUat = isPhase3WorkspaceUatVisible();

  let postsQuery = admin
    .from("posts")
    .select(
      "id, concept, caption, platform, content_type, image_url, video_url, scheduled_at, published_at, pipeline_stage, impressions, reach, engagement, clicks, analytics_pulled_at, gate1_status, gate2_status"
    )
    .eq("company_id", company.id)
    .order("created_at", { ascending: false });

  if (!showControlledUat) {
    postsQuery = postsQuery
      .neq("pipeline_stage", "live_uat")
      .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
      .not("concept", "ilike", "%__PHASE24_VAL_UAT__%");
  }

  const { data: posts } = await postsQuery;

  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <ClientPostsView company={company} posts={posts ?? []} />
    </ClientLayout>
  );
}
