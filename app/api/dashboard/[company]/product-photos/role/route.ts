import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { assertClientCompanyAccess } from "@/lib/data/client-settings-access";
import type { ProductPhotoRole } from "@/lib/products/constants";
import { setProductPhotoRole } from "@/lib/products/photo-admin";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";

type RouteContext = {
  params: { company: string };
};

const bodySchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["primary", "alternate", "detail"]),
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
      return apiError("id and role are required.", 400);
    }

    await setProductPhotoRole({
      photoId: parsed.data.id,
      companyId: company.id,
      role: parsed.data.role as ProductPhotoRole,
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
      error instanceof Error ? error.message : "Failed to update photo role.";
    return apiError(message, 500);
  }
}
