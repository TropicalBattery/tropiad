import { createAdminClient } from "@/lib/supabase/admin";
import { getSingleCompanyId } from "@/lib/config/single-company";
import {
  PRODUCT_ASSETS_BUCKET,
  PRODUCT_UPLOADS_PREFIX,
  type ProductPhotoRole,
} from "@/lib/products/constants";
import { parseProductFilename } from "@/lib/products/filename-parse";
import {
  loadInventoryCatalogue,
  matchParsedFilename,
  sanitizeConfirmedPhotoDescription,
} from "@/lib/products/match-inventory";
import { processPhotoDerivatives } from "@/lib/products/storage-sync";

/**
 * Confirm a suggested/ambiguous photo against a specific SKU.
 * Optionally promote to primary (demotes other actives for that SKU).
 */
export async function confirmProductPhotoMatch(options: {
  photoId: string;
  sku: string;
  companyId?: string;
  email?: string | null;
  makePrimary?: boolean;
  activate?: boolean;
}): Promise<void> {
  const companyId = options.companyId ?? getSingleCompanyId();
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const { data: photo, error } = await admin
    .from("product_photos")
    .select("id, company_id, original_storage_path, description")
    .eq("id", options.photoId)
    .eq("company_id", companyId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!photo) {
    throw new Error("Product photo not found.");
  }

  if (options.makePrimary) {
    await admin
      .from("product_photos")
      .update({
        role: "alternate",
        updated_at: now,
      })
      .eq("company_id", companyId)
      .eq("sku", options.sku)
      .eq("role", "primary")
      .eq("active", true)
      .neq("id", options.photoId);
  }

  const sanitizedDescription = sanitizeConfirmedPhotoDescription(
    photo.description
  );

  const { error: updateError } = await admin
    .from("product_photos")
    .update({
      sku: options.sku,
      match_status: "confirmed",
      match_method: "manual_confirm",
      match_confidence: "high",
      suggested_sku: options.sku,
      description: sanitizedDescription,
      match_notes: "Confirmed product photograph.",
      confirmed_at: now,
      confirmed_by_email: options.email ?? null,
      role: options.makePrimary ? "primary" : "alternate",
      active: options.activate ?? true,
      updated_at: now,
    })
    .eq("id", options.photoId);

  if (updateError) {
    throw new Error(updateError.message);
  }
}

export async function setProductPhotoRole(options: {
  photoId: string;
  role: ProductPhotoRole;
  companyId?: string;
}): Promise<void> {
  const companyId = options.companyId ?? getSingleCompanyId();
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const { data: photo, error } = await admin
    .from("product_photos")
    .select("id, sku, active, match_status")
    .eq("id", options.photoId)
    .eq("company_id", companyId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!photo) {
    throw new Error("Product photo not found.");
  }

  if (options.role === "primary") {
    if (!photo.sku || photo.match_status !== "confirmed") {
      throw new Error(
        "Only confirmed photos with a SKU can be set as primary."
      );
    }
    await admin
      .from("product_photos")
      .update({ role: "alternate", updated_at: now })
      .eq("company_id", companyId)
      .eq("sku", photo.sku)
      .eq("role", "primary")
      .eq("active", true)
      .neq("id", options.photoId);
  }

  const { error: updateError } = await admin
    .from("product_photos")
    .update({ role: options.role, updated_at: now })
    .eq("id", options.photoId);

  if (updateError) {
    throw new Error(updateError.message);
  }
}

function sanitizeUploadFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? "upload.jpg";
  return base.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-");
}

/**
 * Register a dashboard upload into Storage + product_photos using the same
 * matching / derivative pipeline as storage sync.
 */
export async function registerUploadedProductPhoto(options: {
  companyId: string;
  file: File | Blob;
  filename: string;
  name?: string | null;
  description?: string | null;
  processDerivatives?: boolean;
}): Promise<{ id: string }> {
  const admin = createAdminClient();
  const companyId = options.companyId;
  const safeName = sanitizeUploadFilename(options.filename);
  const storagePath = `${PRODUCT_UPLOADS_PREFIX}${Date.now()}-${safeName}`;
  const contentType =
    "type" in options.file && typeof options.file.type === "string"
      ? options.file.type
      : "application/octet-stream";

  const { error: uploadError } = await admin.storage
    .from(PRODUCT_ASSETS_BUCKET)
    .upload(storagePath, options.file, {
      upsert: false,
      contentType,
    });

  if (uploadError) {
    throw new Error(uploadError.message);
  }

  const {
    data: { publicUrl },
  } = admin.storage.from(PRODUCT_ASSETS_BUCKET).getPublicUrl(storagePath);

  const parsed = parseProductFilename(storagePath);
  const catalogue = await loadInventoryCatalogue();
  const match = matchParsedFilename(parsed, catalogue);
  const displayName =
    options.name?.trim() ||
    match.suggestedName ||
    match.parsed.detectedIdentifier ||
    safeName;

  const { data, error } = await admin
    .from("product_photos")
    .insert({
      company_id: companyId,
      name: displayName,
      description: options.description ?? match.matchNotes,
      photo_url: publicUrl,
      active: false,
      original_storage_path: storagePath,
      original_filename: safeName,
      mime_type: contentType.startsWith("image/") ? contentType : null,
      match_status: match.matchStatus,
      match_method: match.matchMethod,
      match_confidence: match.matchConfidence,
      suggested_sku: match.suggestedSku,
      alternative_skus: match.alternativeSkus,
      match_notes: match.matchNotes,
      role: "alternate",
      processing_status: "pending",
      updated_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to register uploaded photo.");
  }

  if (options.processDerivatives !== false) {
    try {
      await processPhotoDerivatives(data.id);
    } catch (err) {
      // Row remains with processing_status=error for retry.
      console.warn(
        `[product-photos] derivative processing failed for ${data.id}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  return { id: data.id };
}

export async function retryProductPhotoProcessing(options: {
  photoId: string;
  companyId?: string;
}): Promise<void> {
  const companyId = options.companyId ?? getSingleCompanyId();
  const admin = createAdminClient();
  const { data: photo, error } = await admin
    .from("product_photos")
    .select("id, company_id, original_storage_path")
    .eq("id", options.photoId)
    .eq("company_id", companyId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!photo) {
    throw new Error("Product photo not found.");
  }
  if (!photo.original_storage_path) {
    throw new Error("Photo has no original_storage_path to reprocess.");
  }

  await processPhotoDerivatives(photo.id);
}
