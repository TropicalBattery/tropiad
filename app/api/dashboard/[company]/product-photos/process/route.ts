import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { assertClientCompanyAccess } from "@/lib/data/client-settings-access";
import { retryProductPhotoProcessing } from "@/lib/products/photo-admin";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

type RouteContext = {
  params: { company: string };
};

const bodySchema = z.object({
  id: z.string().uuid(),
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const company = await assertClientCompanyAccess(context.params.company);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError("Invalid JSON body", 400);
    }

    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return apiError("id is required.", 400);
    }

    await retryProductPhotoProcessing({
      photoId: parsed.data.id,
      companyId: company.id,
    });

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("product_photos")
      .select("*")
      .eq("id", parsed.data.id)
      .single();

    if (error || !data) {
      return apiError(error?.message ?? "Failed to load updated photo.", 500);
    }

    return apiSuccess(data as ProductPhoto);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to reprocess photo.";
    return apiError(message, 500);
  }
}
