import { apiError } from "@/lib/api/response";
import { requireOperatorSession, type SessionUser } from "@/lib/auth/session";
import { isSingleCompanySlug } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/server";

export type BrandkitAccess =
  | {
      ok: true;
      sessionUser: SessionUser;
      company: { id: string; slug: string };
      admin: ReturnType<typeof createAdminClient>;
    }
  | { ok: false; response: Response };

/** Operator session (same guard as /admin routes) + the pinned company for the slug. */
export async function requireBrandkitAccess(companySlug: string): Promise<BrandkitAccess> {
  const session = await requireOperatorSession();
  if (!session.ok) {
    return { ok: false, response: session.response };
  }

  if (!isSingleCompanySlug(companySlug)) {
    return { ok: false, response: apiError("Company not found.", 404) };
  }

  const admin = createAdminClient();
  const { data: company, error } = await admin
    .from("companies")
    .select("id, slug")
    .eq("slug", companySlug)
    .maybeSingle();

  if (error) {
    return { ok: false, response: apiError(error.message, 500) };
  }
  if (!company) {
    return { ok: false, response: apiError("Company not found.", 404) };
  }

  return { ok: true, sessionUser: session.user, company, admin };
}
