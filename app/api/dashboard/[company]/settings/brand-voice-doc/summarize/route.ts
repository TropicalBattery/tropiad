import { apiError, apiSuccess } from "@/lib/api/response";
import type { BrandVoiceDocResponse } from "@/lib/brandkit/assets";
import { readBrandVoiceDocState, requireBrandkitAccess } from "@/lib/brandkit/server";
import { summarizeAndAuditBrandVoiceDoc } from "@/lib/brandkit/voice-doc-summary";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type RouteContext = {
  params: { company: string };
};

/** Retries analysis of the current brand voice document (status failed, pending, or never analysed). */
export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const access = await requireBrandkitAccess(params.company);
    if (!access.ok) {
      return access.response;
    }
    const { admin, company, sessionUser } = access;

    const current = await readBrandVoiceDocState(admin, company.id);
    if (!current.ok) {
      return apiError(current.error, 404);
    }

    const path = current.state.brand_voice_doc_path;
    if (!path) {
      return apiError("No brand voice document is uploaded.", 400);
    }
    if (current.state.brand_voice_doc_summary_status === "ready") {
      return apiError("This brand voice document has already been analysed.", 409);
    }

    const { error } = await admin
      .from("brand_configs")
      .update({
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: "pending",
        brand_voice_doc_summarized_at: null,
      })
      .eq("company_id", company.id)
      .eq("brand_voice_doc_path", path);

    if (error) {
      return apiError(error.message, 500);
    }

    const summarized = await summarizeAndAuditBrandVoiceDoc({
      admin,
      companyId: company.id,
      brandConfigId: current.brandConfigId,
      sessionUser,
      trigger: "retry",
    });

    if (!summarized.ok) {
      return apiError(summarized.error, 500);
    }

    return apiSuccess<BrandVoiceDocResponse>(summarized.state);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to analyse brand voice document.";
    return apiError(message, 500);
  }
}
