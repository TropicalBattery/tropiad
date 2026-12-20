import { apiError } from "@/lib/api/response";
import { requireOperatorSession, type SessionUser } from "@/lib/auth/session";
import {
  parseBrandVoiceDocSummaryStatus,
  type BrandVoiceDocState,
} from "@/lib/brandkit/assets";
import { isSingleCompanySlug } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/server";

export const BRAND_VOICE_DOC_STATE_COLUMNS =
  "id, brand_voice_doc_path, brand_voice_doc_filename, brand_voice_doc_summary, brand_voice_doc_summary_status, brand_voice_doc_summarized_at" as const;

export async function readBrandVoiceDocState(
  admin: ReturnType<typeof createAdminClient>,
  companyId: string
): Promise<
  { ok: true; brandConfigId: string; state: BrandVoiceDocState } | { ok: false; error: string }
> {
  const { data, error } = await admin
    .from("brand_configs")
    .select(BRAND_VOICE_DOC_STATE_COLUMNS)
    .eq("company_id", companyId)
    .single();

  if (error || !data) {
    return { ok: false, error: error?.message ?? "Brand configuration not found." };
  }

  return {
    ok: true,
    brandConfigId: data.id,
    state: {
      brand_voice_doc_path: data.brand_voice_doc_path ?? null,
      brand_voice_doc_filename: data.brand_voice_doc_filename ?? null,
      brand_voice_doc_summary: data.brand_voice_doc_summary ?? null,
      brand_voice_doc_summary_status: parseBrandVoiceDocSummaryStatus(
        data.brand_voice_doc_summary_status
      ),
      brand_voice_doc_summarized_at: data.brand_voice_doc_summarized_at ?? null,
    },
  };
}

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
