import { apiError, apiSuccess } from "@/lib/api/response";
import { writeAuditLog, type BrandkitAssetType } from "@/lib/audit/log";
import {
  BRAND_ASSETS_BUCKET,
  buildBrandVoiceObjectPath,
  EMPTY_BRAND_VOICE_DOC_STATE,
  validateBrandkitFile,
  VOICE_DOC_TYPES,
  type BrandVoiceDocResponse,
} from "@/lib/brandkit/assets";
import { readBrandVoiceDocState, requireBrandkitAccess } from "@/lib/brandkit/server";
import { summarizeAndAuditBrandVoiceDoc } from "@/lib/brandkit/voice-doc-summary";

export const dynamic = "force-dynamic";
/** Upload includes the one-off Claude summary of the document. */
export const maxDuration = 60;

type RouteContext = {
  params: { company: string };
};

const ASSET_TYPE: BrandkitAssetType = "voice_doc";

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requireBrandkitAccess(params.company);
    if (!access.ok) {
      return access.response;
    }
    const { admin, company, sessionUser } = access;

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return apiError("Invalid form data.", 400);
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      return apiError("Brand voice document file is required.", 400);
    }

    const validation = validateBrandkitFile(file, VOICE_DOC_TYPES, "Brand voice document");
    if (!validation.ok) {
      return apiError(validation.error, 400);
    }

    const path = buildBrandVoiceObjectPath(company.slug, file.name);
    const { error: uploadError } = await admin.storage
      .from(BRAND_ASSETS_BUCKET)
      .upload(path, file, { upsert: false, contentType: validation.contentType });

    if (uploadError) {
      return apiError(`Upload failed: ${uploadError.message}`, 500);
    }

    // A replaced document's summary is cleared here; the new one starts as pending.
    const { data, error } = await admin
      .from("brand_configs")
      .update({
        brand_voice_doc_path: path,
        brand_voice_doc_filename: file.name,
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: "pending",
        brand_voice_doc_summarized_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", company.id)
      .select("id")
      .single();

    if (error || !data) {
      await admin.storage.from(BRAND_ASSETS_BUCKET).remove([path]);
      return apiError(error?.message ?? "Failed to save brand voice document.", 500);
    }

    await writeAuditLog({
      actorEmail: sessionUser.email,
      actorRole: sessionUser.role,
      action: "brandkit.asset_uploaded",
      entityType: "brand_config",
      entityId: data.id,
      metadata: {
        asset_type: ASSET_TYPE,
        filename: file.name,
        path,
        content_type: validation.contentType,
        size_bytes: file.size,
      },
    });

    const summarized = await summarizeAndAuditBrandVoiceDoc({
      admin,
      companyId: company.id,
      brandConfigId: data.id,
      sessionUser,
      trigger: "upload",
    });

    if (!summarized.ok) {
      // The upload itself succeeded; report it even if the state re-read failed.
      return apiSuccess<BrandVoiceDocResponse>({
        brand_voice_doc_path: path,
        brand_voice_doc_filename: file.name,
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: "pending",
        brand_voice_doc_summarized_at: null,
        summary_error: summarized.error,
      });
    }

    return apiSuccess<BrandVoiceDocResponse>(summarized.state);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to upload brand voice document.";
    return apiError(message, 500);
  }
}

export async function DELETE(_request: Request, { params }: RouteContext) {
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

    if (!current.state.brand_voice_doc_path) {
      return apiSuccess<BrandVoiceDocResponse>({
        ...EMPTY_BRAND_VOICE_DOC_STATE,
        summary_error: null,
      });
    }

    const { error } = await admin
      .from("brand_configs")
      .update({
        brand_voice_doc_path: null,
        brand_voice_doc_filename: null,
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: null,
        brand_voice_doc_summarized_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", company.id);

    if (error) {
      return apiError(error.message, 500);
    }

    await writeAuditLog({
      actorEmail: sessionUser.email,
      actorRole: sessionUser.role,
      action: "brandkit.asset_removed",
      entityType: "brand_config",
      entityId: current.brandConfigId,
      metadata: {
        asset_type: ASSET_TYPE,
        filename: current.state.brand_voice_doc_filename,
        path: current.state.brand_voice_doc_path,
      },
    });

    return apiSuccess<BrandVoiceDocResponse>({
      ...EMPTY_BRAND_VOICE_DOC_STATE,
      summary_error: null,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to remove brand voice document.";
    return apiError(message, 500);
  }
}
