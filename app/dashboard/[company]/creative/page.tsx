import { ClientLayout } from "@/components/layout/ClientLayout";
import { CreativeCenterLanding } from "@/components/creative/CreativeCenterLanding";
import { getCompanyPageContext } from "@/lib/data/company-page";

type PageProps = { params: { company: string } };

export default async function CreativeCenterPage({ params }: PageProps) {
  const { sessionUser, company, pendingApprovalCount } = await getCompanyPageContext(
    params.company
  );
  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <CreativeCenterLanding companySlug={company.slug} />
    </ClientLayout>
  );
}
