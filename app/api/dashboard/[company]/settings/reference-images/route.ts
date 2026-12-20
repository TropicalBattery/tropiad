import { apiError, apiSuccess } from "@/lib/api/response";
import { writeAuditLog, type BrandkitAssetType } from "@/lib/audit/log";
import {
  BRAND_ASSETS_BUCKET,
  buildBrandVoiceObjectPath,
  MAX_REFERENCE_IMAGES,
  parseReferenceImages,
  REFERENCE_IMAGE_TYPES,
  validateBrandkitFile,
  type ReferenceImage,
  type ReferenceImagesState,
} from "@/lib/brandkit/assets";
import { requireBrandkitAccess } from "@/lib/brandkit/server";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: { company: string };
};

const ASSET_TYPE: BrandkitAssetType = "reference_image";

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

    const files = [...formData.getAll("files"), ...formData.getAll("file")].filter(
      (entry): entry is File => entry instanceof File
    );
    if (files.length === 0) {
      return apiError("At least one reference image is required.", 400);
    }

    const validated: { file: File; contentType: string }[] = [];
    for (const file of files) {
      const result = validateBrandkitFile(file, REFERENCE_IMAGE_TYPES, "Reference image");
      if (!result.ok) {
        return apiError(result.error, 400);
      }
      validated.push({ file, contentType: result.contentType });
    }

    const { data: current, error: readError } = await admin
      .from("brand_configs")
      .select("id, visual_reference_images")
      .eq("company_id", company.id)
      .single();

    if (readError || !current) {
      return apiError(readError?.message ?? "Brand configuration not found.", 404);
    }

    const existing = parseReferenceImages(current.visual_reference_images);
    if (existing.length + validated.length > MAX_REFERENCE_IMAGES) {
      return apiError(
        `You can keep up to ${MAX_REFERENCE_IMAGES} reference images. Remove some before uploading more.`,
        400
      );
    }

    const uploaded: (ReferenceImage & { contentType: string; size: number })[] = [];
    for (const { file, contentType } of validated) {
      const path = buildBrandVoiceObjectPath(company.slug, file.name);
      const { error: uploadError } = await admin.storage
        .from(BRAND_ASSETS_BUCKET)
        .upload(path, file, { upsert: false, contentType });

      if (uploadError) {
        if (uploaded.length > 0) {
          await admin.storage.from(BRAND_ASSETS_BUCKET).remove(uploaded.map((item) => item.path));
        }
        return apiError(`Upload failed for "${file.name}": ${uploadError.message}`, 500);
      }
      uploaded.push({ path, filename: file.name, contentType, size: file.size });
    }

    const next: ReferenceImage[] = [
      ...existing,
      ...uploaded.map(({ path, filename }) => ({ path, filename })),
    ];

    const { error: updateError } = await admin
      .from("brand_configs")
      .update({
        visual_reference_images: next,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", company.id);

    if (updateError) {
      await admin.storage.from(BRAND_ASSETS_BUCKET).remove(uploaded.map((item) => item.path));
      return apiError(updateError.message, 500);
    }

    for (const item of uploaded) {
      await writeAuditLog({
        actorEmail: sessionUser.email,
        actorRole: sessionUser.role,
        action: "brandkit.asset_uploaded",
        entityType: "brand_config",
        entityId: current.id,
        metadata: {
          asset_type: ASSET_TYPE,
          filename: item.filename,
          path: item.path,
          content_type: item.contentType,
          size_bytes: item.size,
        },
      });
    }

    return apiSuccess<ReferenceImagesState>({ visual_reference_images: next });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to upload reference images.";
    return apiError(message, 500);
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const access = await requireBrandkitAccess(params.company);
    if (!access.ok) {
      return access.response;
    }
    const { admin, company, sessionUser } = access;

    const body = (await request.json().catch(() => null)) as { path?: unknown } | null;
    const path = typeof body?.path === "string" ? body.path : "";
    if (!path) {
      return apiError("path is required.", 400);
    }

    const { data: current, error: readError } = await admin
      .from("brand_configs")
      .select("id, visual_reference_images")
      .eq("company_id", company.id)
      .single();

    if (readError || !current) {
      return apiError(readError?.message ?? "Brand configuration not found.", 404);
    }

    const existing = parseReferenceImages(current.visual_reference_images);
    const removed = existing.find((item) => item.path === path);
    if (!removed) {
      return apiError("Reference image not found.", 404);
    }

    const next = existing.filter((item) => item.path !== path);
    const { error: updateError } = await admin
      .from("brand_configs")
      .update({
        visual_reference_images: next,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", company.id);

    if (updateError) {
      return apiError(updateError.message, 500);
    }

    await writeAuditLog({
      actorEmail: sessionUser.email,
      actorRole: sessionUser.role,
      action: "brandkit.asset_removed",
      entityType: "brand_config",
      entityId: current.id,
      metadata: {
        asset_type: ASSET_TYPE,
        filename: removed.filename,
        path: removed.path,
      },
    });

    return apiSuccess<ReferenceImagesState>({ visual_reference_images: next });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to remove reference image.";
    return apiError(message, 500);
  }
}
