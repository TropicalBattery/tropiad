import { ClientAnalyticsView } from "@/components/client/ClientAnalyticsView";
import { ClientLayout } from "@/components/layout/ClientLayout";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { isPhase3WorkspaceUatVisible } from "@/lib/phase3-uat/controlled";
import { createAdminClient } from "@/lib/supabase/server";

type PageProps = {
  params: { company: string };
};

export default async function ClientAnalyticsPage({ params }: PageProps) {
  const { sessionUser, company, pendingApprovalCount } = await getCompanyPageContext(params.company);
  const admin = createAdminClient();
  const showControlledUat = isPhase3WorkspaceUatVisible();

  let postsQuery = admin
    .from("posts")
    .select(
      "id, concept, platform, content_type, image_url, published_at, impressions, reach, engagement, clicks, content_category"
    )
    .eq("company_id", company.id)
    .eq("pipeline_stage", "published")
    .order("published_at", { ascending: false });

  if (!showControlledUat) {
    postsQuery = postsQuery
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
      <ClientAnalyticsView posts={posts ?? []} />
    </ClientLayout>
  );
}
