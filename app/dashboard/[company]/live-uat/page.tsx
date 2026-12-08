import { notFound } from "next/navigation";

import { LiveUatPanel } from "@/components/dashboard/LiveUatPanel";
import { ClientLayout } from "@/components/layout/ClientLayout";
import { getCompanyPageContext } from "@/lib/data/company-page";

type PageProps = {
  params: { company: string };
};

export default async function LiveUatPage({ params }: PageProps) {
  // Local-only control surface — never expose on production Vercel demos.
  if (
    process.env.NODE_ENV === "production" &&
    process.env.CREATIVE_LIVE_UAT_UI !== "true"
  ) {
    notFound();
  }

  const { sessionUser, company, pendingApprovalCount } =
    await getCompanyPageContext(params.company);

  return (
    <ClientLayout
      companySlug={company.slug}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <div className="mx-auto max-w-6xl px-4 py-8">
        <LiveUatPanel />
      </div>
    </ClientLayout>
  );
}
