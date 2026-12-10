import { apiError, apiSuccess } from "@/lib/api/response";
import { requireAppSession } from "@/lib/api/require-post-access";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Promotion } from "@/lib/supabase/types";
import { updatePromotionStatusSchema } from "@/lib/validations/promotions";

type RouteContext = {
  params: { id: string };
};

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const access = await requireAppSession();
    if (!access.ok) {
      return access.response;
    }

    const body: unknown = await request.json();
    const parsed = updatePromotionStatusSchema.safeParse(body);

    if (!parsed.success) {
      const message =
        parsed.error.issues.map((issue) => issue.message).join(". ") ||
        "Invalid promotion status.";
      return apiError(message, 400);
    }

    const updatePayload: Record<string, unknown> = {};
    if (parsed.data.status !== undefined) {
      updatePayload.status = parsed.data.status;
    }
    if (parsed.data.approval_status !== undefined) {
      updatePayload.approval_status = parsed.data.approval_status;
      if (parsed.data.approval_status === "approved") {
        updatePayload.approved_at = new Date().toISOString();
        updatePayload.approved_by_email = access.sessionUser.email ?? null;
      }
    }
    if (parsed.data.scope !== undefined) {
      updatePayload.scope = parsed.data.scope;
    }
    if (parsed.data.target_skus !== undefined) {
      updatePayload.target_skus = parsed.data.target_skus
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }
    if (parsed.data.approved_copy !== undefined) {
      updatePayload.approved_copy = parsed.data.approved_copy?.trim() || null;
    }
    if (parsed.data.approved_selling_price !== undefined) {
      updatePayload.approved_selling_price = parsed.data.approved_selling_price;
    }
    if (parsed.data.currency !== undefined) {
      updatePayload.currency = parsed.data.currency;
    }
    if (parsed.data.conditions !== undefined) {
      updatePayload.conditions = parsed.data.conditions?.trim() || null;
    }

    if (Object.keys(updatePayload).length === 0) {
      return apiError("No update fields provided.", 400);
    }

    const supabase = createAdminClient();
    let { data, error } = await supabase
      .from("promotions")
      .update(updatePayload as never)
      .eq("id", params.id)
      .eq("company_id", access.companyId)
      .select("*")
      .single();

    if (
      error &&
      /approval_status|approved_at|approved_by_email|scope|target_skus|approved_copy|approved_selling_price|conditions|currency/i.test(
        error.message
      ) &&
      parsed.data.status
    ) {
      ({ data, error } = await supabase
        .from("promotions")
        .update({ status: parsed.data.status })
        .eq("id", params.id)
        .eq("company_id", access.companyId)
        .select("*")
        .single());
    }

    if (error || !data) {
      return apiError(error?.message ?? "Promotion not found.", 404);
    }

    return apiSuccess(data as Promotion);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update promotion.";
    return apiError(message, 500);
  }
}
