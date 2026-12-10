import { NextRequest } from "next/server";
import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { assertClientCompanyAccess } from "@/lib/data/client-settings-access";
import { registerUploadedProductPhoto } from "@/lib/products/photo-admin";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";

const ACCEPTED_PHOTO_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const MAX_SIZE_MB = 10;
const MAX_BULK_FILES = 20;

const patchProductPhotoSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  active: z.boolean().optional(),
  sku: z.string().nullable().optional(),
  role: z.enum(["primary", "alternate", "detail"]).optional(),
});

type RouteContext = {
  params: { company: string };
};

async function getCompanyFromContext(context: RouteContext) {
  return assertClientCompanyAccess(context.params.company);
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const company = await getCompanyFromContext(context);
    const admin = createAdminClient();
    const url = request.nextUrl;
    const matchStatus = url.searchParams.get("matchStatus");
    const processingStatus = url.searchParams.get("processingStatus");
    const activeParam = url.searchParams.get("active");
    const search = url.searchParams.get("q")?.trim() ?? "";
    const role = url.searchParams.get("role");
    const includeOverstock = url.searchParams.get("includeOverstock") === "true";

    let query = admin
      .from("product_photos")
      .select("*")
      .eq("company_id", company.id)
      .order("created_at", { ascending: false });

    if (
      matchStatus &&
      ["unmatched", "ambiguous", "suggested", "confirmed", "rejected"].includes(
        matchStatus
      )
    ) {
      query = query.eq("match_status", matchStatus);
    }

    if (
      processingStatus &&
      ["pending", "processing", "ready", "error"].includes(processingStatus)
    ) {
      query = query.eq("processing_status", processingStatus);
    }

    if (activeParam === "true") {
      query = query.eq("active", true);
    } else if (activeParam === "false") {
      query = query.eq("active", false);
    }

    if (role && ["primary", "alternate", "detail"].includes(role)) {
      query = query.eq("role", role);
    }

    const { data, error } = await query;

    if (error) {
      return apiError(error.message, 500);
    }

    let photos = (data ?? []) as ProductPhoto[];

    if (search) {
      const needle = search.toLowerCase();
      photos = photos.filter((photo) => {
        const haystack = [
          photo.name,
          photo.description,
          photo.sku,
          photo.suggested_sku,
          photo.original_filename,
          photo.original_storage_path,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return haystack.includes(needle);
      });
    }

    if (includeOverstock) {
      const { enrichPhotosWithLiveOverstock } = await import(
        "@/lib/products/overstock-review"
      );
      const enriched = await enrichPhotosWithLiveOverstock(company.id, photos);
      return apiSuccess(enriched.photos);
    }

    return apiSuccess(photos);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch product photos.";
    return apiError(message, 500);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const company = await getCompanyFromContext(context);

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return apiError("Invalid form data", 400);
    }

    const name = String(formData.get("name") ?? "").trim();
    const descriptionRaw = formData.get("description");
    const description =
      typeof descriptionRaw === "string" && descriptionRaw.trim()
        ? descriptionRaw.trim()
        : null;

    const files: File[] = [];
    const single = formData.get("file");
    if (single instanceof File) {
      files.push(single);
    }
    for (const value of formData.getAll("files")) {
      if (value instanceof File) {
        files.push(value);
      }
    }

    if (files.length === 0) {
      return apiError("Photo file is required", 400);
    }

    if (files.length > MAX_BULK_FILES) {
      return apiError(`Upload at most ${MAX_BULK_FILES} files at once.`, 400);
    }

    // Single-file legacy path still requires a product name for compatibility.
    if (files.length === 1 && !name) {
      return apiError("Product name is required", 400);
    }

    for (const file of files) {
      if (!ACCEPTED_PHOTO_TYPES.has(file.type)) {
        return apiError("Please upload PNG, JPG, or WEBP files only.", 400);
      }
      if (file.size > MAX_SIZE_MB * 1024 * 1024) {
        return apiError(`Each photo must be under ${MAX_SIZE_MB}MB.`, 400);
      }
    }

    const created: ProductPhoto[] = [];
    const errors: Array<{ filename: string; message: string }> = [];
    const admin = createAdminClient();

    for (const file of files) {
      try {
        const { id } = await registerUploadedProductPhoto({
          companyId: company.id,
          file,
          filename: file.name,
          name: files.length === 1 ? name : name || null,
          description,
          processDerivatives: true,
        });

        const { data, error } = await admin
          .from("product_photos")
          .select("*")
          .eq("id", id)
          .single();

        if (error || !data) {
          errors.push({
            filename: file.name,
            message: error?.message ?? "Failed to load registered photo.",
          });
          continue;
        }

        created.push(data as ProductPhoto);
      } catch (err) {
        errors.push({
          filename: file.name,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (created.length === 0) {
      return apiError(
        errors[0]?.message ?? "Failed to create product photo.",
        500
      );
    }

    if (files.length === 1) {
      return apiSuccess(created[0], 201);
    }

    return apiSuccess({ photos: created, errors }, 201);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create product photo.";
    return apiError(message, 500);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const company = await getCompanyFromContext(context);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError("Invalid JSON body", 400);
    }

    const parsed = patchProductPhotoSchema.safeParse(body);
    if (!parsed.success) {
      const message =
        parsed.error.issues.map((issue) => issue.message).join(". ") ||
        "Invalid request body";
      return apiError(message, 400);
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchError } = await admin
      .from("product_photos")
      .select("id, company_id")
      .eq("id", parsed.data.id)
      .maybeSingle();

    if (fetchError) {
      return apiError(fetchError.message, 500);
    }

    if (!existing || existing.company_id !== company.id) {
      return apiError("Product photo not found.", 404);
    }

    const updates: {
      name?: string;
      description?: string | null;
      active?: boolean;
      sku?: string | null;
      role?: string;
      updated_at?: string;
    } = {
      updated_at: new Date().toISOString(),
    };
    if (parsed.data.name !== undefined) {
      updates.name = parsed.data.name.trim();
    }
    if (parsed.data.description !== undefined) {
      updates.description = parsed.data.description;
    }
    if (parsed.data.active !== undefined) {
      updates.active = parsed.data.active;
    }
    if (parsed.data.sku !== undefined) {
      updates.sku = parsed.data.sku?.trim() || null;
    }
    if (parsed.data.role !== undefined) {
      updates.role = parsed.data.role;
    }

    if (Object.keys(updates).length <= 1) {
      return apiError("No fields to update.", 400);
    }

    const { data, error } = await admin
      .from("product_photos")
      .update(updates)
      .eq("id", parsed.data.id)
      .select("*")
      .single();

    if (error || !data) {
      return apiError(error?.message ?? "Failed to update product photo.", 500);
    }

    return apiSuccess(data as ProductPhoto);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update product photo.";
    return apiError(message, 500);
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  try {
    const company = await getCompanyFromContext(context);
    const id = request.nextUrl.searchParams.get("id");

    if (!id) {
      return apiError("id query parameter is required.", 400);
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchError } = await admin
      .from("product_photos")
      .select("id, company_id")
      .eq("id", id)
      .maybeSingle();

    if (fetchError) {
      return apiError(fetchError.message, 500);
    }

    if (!existing || existing.company_id !== company.id) {
      return apiError("Product photo not found.", 404);
    }

    // Soft-deactivate preferred over hard delete for synced originals;
    // hard delete remains for explicit removal of library rows only.
    const { error } = await admin.from("product_photos").delete().eq("id", id);

    if (error) {
      return apiError(error.message, 500);
    }

    return apiSuccess({ id });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to delete product photo.";
    return apiError(message, 500);
  }
}
