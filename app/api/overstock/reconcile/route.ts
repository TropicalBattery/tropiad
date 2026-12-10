import { getSessionUser } from "@/lib/auth/session";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import { apiError, apiSuccess } from "@/lib/api/response";
import { getSingleCompanyId } from "@/lib/config/single-company";
import {
  buildQueueReconciliationReport,
  listQueuedOverstockSelections,
} from "@/lib/overstock/queue";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type ReconcileBody = {
  selectionId?: string;
  action?: "supersede_duplicate" | "cancel" | "expire" | "reprioritize";
  supersededById?: string;
  priority?: number;
  reason?: string;
};

/**
 * GET /api/overstock/reconcile
 * Read-only report of all queued selections and detected duplicate SKUs.
 */
export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  try {
    const companyId = getSingleCompanyId();
    const queued = await listQueuedOverstockSelections(companyId, {
      includeUat: false,
    });
    const report = buildQueueReconciliationReport(queued);
    return apiSuccess(report);
  } catch (error) {
    return apiError(
      error instanceof Error ? error.message : "Failed to load queue report.",
      500
    );
  }
}

/**
 * POST /api/overstock/reconcile
 * Operator-triggered reconciliation of queued overstock selections.
 * NEVER runs automatically; always requires an authenticated operator action.
 */
export async function POST(request: Request) {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  try {
    const body = (await request.json()) as ReconcileBody;
    const selectionId = body.selectionId?.trim();
    const action = body.action;

    if (!selectionId || !action) {
      return apiError("selectionId and action are required.", 400);
    }

    const companyId = getSingleCompanyId();
    const admin = createAdminClient();

    const { data: existing, error: fetchError } = await admin
      .from("overstock_selections")
      .select("*")
      .eq("id", selectionId)
      .eq("company_id", companyId)
      .maybeSingle();

    if (fetchError || !existing) {
      return apiError("Overstock selection not found.", 404);
    }

    if (existing.status !== "queued") {
      return apiError(
        `Selection is in status "${existing.status}" and cannot be reconciled.`,
        409
      );
    }

    if (action === "reprioritize") {
      const nextPriority = Number(body.priority);
      if (!Number.isFinite(nextPriority) || nextPriority < 1 || nextPriority > 999) {
        return apiError("priority must be an integer between 1 and 999.", 400);
      }
      const { data: updated, error: updateError } = await admin
        .from("overstock_selections")
        .update({ priority: Math.round(nextPriority) })
        .eq("id", selectionId)
        .eq("company_id", companyId)
        .select("*")
        .single();
      if (updateError) {
        return apiError(
          /priority/i.test(updateError.message)
            ? "Priority column requires the Overstock & Promotions migration to be applied first."
            : updateError.message,
          409
        );
      }
      return apiSuccess(updated);
    }

    if (action === "cancel") {
      const { data: updated, error: updateError } = await admin
        .from("overstock_selections")
        .update({ status: "cancelled" })
        .eq("id", selectionId)
        .eq("company_id", companyId)
        .select("*")
        .single();
      if (updateError) return apiError(updateError.message, 500);
      return apiSuccess(updated);
    }

    if (action === "supersede_duplicate") {
      const attempt = await admin
        .from("overstock_selections")
        .update({
          status: "superseded",
          superseded_by_id: body.supersededById ?? null,
          disqualification_reason:
            body.reason?.trim() ||
            `Superseded duplicate selection by ${sessionUser.email ?? "operator"}`,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId)
        .select("*")
        .single();

      if (
        attempt.error &&
        /superseded|disqualification_reason|check constraint/i.test(
          attempt.error.message
        )
      ) {
        // Pre-migration fallback: mark cancelled so operator can still clean duplicates
        const fallback = await admin
          .from("overstock_selections")
          .update({ status: "cancelled" })
          .eq("id", selectionId)
          .eq("company_id", companyId)
          .select("*")
          .single();
        if (fallback.error) return apiError(fallback.error.message, 500);
        return apiSuccess(fallback.data);
      }
      if (attempt.error) return apiError(attempt.error.message, 500);
      return apiSuccess(attempt.data);
    }

    if (action === "expire") {
      const attempt = await admin
        .from("overstock_selections")
        .update({
          status: "expired",
          disqualification_reason:
            body.reason?.trim() ||
            `Marked expired by ${sessionUser.email ?? "operator"}`,
        })
        .eq("id", selectionId)
        .eq("company_id", companyId)
        .select("*")
        .single();

      if (
        attempt.error &&
        /expired|disqualification_reason|check constraint/i.test(
          attempt.error.message
        )
      ) {
        const fallback = await admin
          .from("overstock_selections")
          .update({ status: "cancelled" })
          .eq("id", selectionId)
          .eq("company_id", companyId)
          .select("*")
          .single();
        if (fallback.error) return apiError(fallback.error.message, 500);
        return apiSuccess(fallback.data);
      }
      if (attempt.error) return apiError(attempt.error.message, 500);
      return apiSuccess(attempt.data);
    }

    return apiError("Unsupported reconciliation action.", 400);
  } catch (error) {
    return apiError(
      error instanceof Error ? error.message : "Failed to reconcile selection.",
      500
    );
  }
}
