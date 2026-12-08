import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { getSessionUser } from "@/lib/auth/session";
import { assertClientCompanyAccess } from "@/lib/data/client-settings-access";
import { confirmProductPhotoMatch } from "@/lib/products/photo-admin";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";

type RouteContext = {
  params: { company: string };
};

const bodySchema = z.object({
  id: z.string().uuid(),
  sku: z.string().min(1),
  makePrimary: z.boolean().optional(),
  activate: z.boolean().optional(),
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const company = await assertClientCompanyAccess(context.params.company);
    const sessionUser = await getSessionUser();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError("Invalid JSON body", 400);
    }

    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return apiError("id and sku are required.", 400);
    }

    await confirmProductPhotoMatch({
      photoId: parsed.data.id,
      sku: parsed.data.sku.trim(),
      companyId: company.id,
      email: sessionUser?.email ?? null,
      makePrimary: parsed.data.makePrimary ?? true,
      activate: parsed.data.activate ?? true,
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
      error instanceof Error ? error.message : "Failed to confirm match.";
    return apiError(message, 500);
  }
}
