import { getSessionUser } from "@/lib/auth/session";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import { apiError, apiSuccess } from "@/lib/api/response";
import { writeAuditLog } from "@/lib/audit/log";
import { getSingleCompanyId } from "@/lib/config/single-company";
import {
  approveOverstockRecommendation,
  OverstockApproveError,
} from "@/lib/queries/overstock-analysis";

/** Hobby ceiling is 60s; raise to 300 on Pro if approve+generation path times out. */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

type RouteContext = {
  params: { id: string };
};

export async function POST(request: Request, { params }: RouteContext) {
  const sessionUser = await getSessionUser();

  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  const { id } = params;
  if (!id) {
    return apiError("Recommendation id is required.", 400);
  }

  let postCount: number | undefined;
  let priority: number | undefined;
  let cooldownOverrideReason: string | undefined;
  let promotionId: string | undefined;
  try {
    const body = (await request.json().catch(() => ({}))) as {
      post_count?: unknown;
      postCount?: unknown;
      priority?: unknown;
      cooldownOverrideReason?: unknown;
      promotionId?: unknown;
    };
    const raw = body.post_count ?? body.postCount;
    if (raw !== undefined && raw !== null) {
      postCount = typeof raw === "number" ? raw : Number(raw);
    }
    if (typeof body.priority === "number" && Number.isFinite(body.priority)) {
      priority = body.priority;
    }
    if (typeof body.cooldownOverrideReason === "string") {
      cooldownOverrideReason = body.cooldownOverrideReason;
    }
    if (typeof body.promotionId === "string") {
      promotionId = body.promotionId;
    }
  } catch {
    return apiError("Invalid request body.", 400);
  }

  try {
    const companyId = getSingleCompanyId();
    const result = await approveOverstockRecommendation(
      id,
      companyId,
      sessionUser.email ?? null,
      postCount,
      { priority, cooldownOverrideReason, promotionId }
    );

    await writeAuditLog({
      actorEmail: sessionUser.email,
      actorRole: sessionUser.role,
      action: "overstock.recommendation_approved",
      entityType: "overstock_recommendation",
      entityId: result.recommendation.id,
      metadata: {
        queued_selection_id: result.queuedSelectionId,
        skus: result.recommendation.skus,
        post_count: postCount ?? null,
        priority: priority ?? null,
        promotion_id: promotionId ?? null,
        cooldown_override: Boolean(cooldownOverrideReason),
      },
    });

    return apiSuccess(result, 201);
  } catch (error) {
    if (error instanceof OverstockApproveError) {
      const status =
        error.code === "not_found"
          ? 404
          : error.code === "already_queued" || error.code === "cooldown_blocked"
            ? 409
            : error.code === "expired" || error.code === "validation_failed"
              ? 422
              : 400;
      return apiError(error.message, status, {
        code: error.code,
        overridable: error.code === "cooldown_blocked",
      });
    }

    const message =
      error instanceof Error
        ? error.message
        : "Failed to approve overstock recommendation.";
    return apiError(message, 500);
  }
}
