import { ClientLayout } from "@/components/layout/ClientLayout";
import { CreativeFromPostRedirect } from "@/components/creative/CreativeFromPostRedirect";
import { getCompanyPageContext } from "@/lib/data/company-page";

type PageProps = { params: { company: string; postId: string } };

export default async function CreativeFromPostPage({ params }: PageProps) {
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
      <CreativeFromPostRedirect
        companySlug={company.slug}
        postId={params.postId}
      />
    </ClientLayout>
  );
}
