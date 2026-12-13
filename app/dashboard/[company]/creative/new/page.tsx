import { ClientLayout } from "@/components/layout/ClientLayout";
import { ManualCreateForm } from "@/components/creative/ManualCreateForm";
import { getCompanyPageContext } from "@/lib/data/company-page";

type PageProps = {
  params: { company: string };
  searchParams: { layout?: string; template?: string };
};

export default async function CreativeCenterNewPage({
  params,
  searchParams,
}: PageProps) {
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
      <ManualCreateForm
        companySlug={company.slug}
        initialLayout={searchParams.layout}
        initialTemplateId={searchParams.template}
      />
    </ClientLayout>
  );
}
