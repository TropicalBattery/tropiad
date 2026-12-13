import { notFound } from "next/navigation";

import { ClientLayout } from "@/components/layout/ClientLayout";
import { CreativeEditor } from "@/components/creative/CreativeEditor";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { getCreativeDocument } from "@/lib/creative/document/store";

type PageProps = { params: { company: string; id: string } };

export default async function CreativeEditorPage({ params }: PageProps) {
  const { sessionUser, company, pendingApprovalCount } = await getCompanyPageContext(
    params.company
  );

  let record;
  try {
    record = await getCreativeDocument(company.id, params.id);
  } catch (error) {
    return (
      <ClientLayout
        companySlug={params.company}
        companyName={company.name}
        sessionUser={sessionUser}
        notificationCount={pendingApprovalCount}
      >
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          {error instanceof Error
            ? error.message
            : "Creative Center storage is unavailable."}
        </div>
      </ClientLayout>
    );
  }

  if (!record || record.status === "archived") {
    notFound();
  }

  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <CreativeEditor
        companySlug={company.slug}
        recordId={record.id}
        initialDocument={record.document}
        initialRevision={record.revision}
        initialStatus={record.status}
      />
    </ClientLayout>
  );
}
