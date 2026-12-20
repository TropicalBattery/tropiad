import { apiError, apiSuccess } from "@/lib/api/response";
import { assertPublishingAllowed, isDemoMode } from "@/lib/api/demo-mode";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { isPublishAuthorized } from "@/lib/agents/publish-authorization";
import { publishPost } from "@/lib/agents/scheduler";
import { calculateScheduledAt } from "@/lib/agents/calculate-scheduled-at";
import { writeAuditLog } from "@/lib/audit/log";
import { canFinalApprove, FINAL_APPROVER_REQUIRED_MESSAGE } from "@/lib/auth/roles";

/** Hobby ceiling is 60s (legacy Hobby default is ~10s without this). */
export const maxDuration = 60;

type RouteContext = {
  params: {
    id: string;
  };
};

type PublishBody = {
  immediate?: boolean;
  /** When true, sets scheduled_at (authorize) then publishes. */
  authorize?: boolean;
  /** ISO schedule time when authorizing without immediate publish. */
  scheduledAt?: string;
};

/**
 * Explicit publication authorization + Zernio publish.
 * Creative Gate 2 approval alone is not sufficient.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    if (!canFinalApprove(access.sessionUser.role)) {
      return apiError(FINAL_APPROVER_REQUIRED_MESSAGE, 403);
    }

    let body: PublishBody = {};
    try {
      body = (await request.json()) as PublishBody;
    } catch {
      body = {};
    }

    const immediate = Boolean(body.immediate);
    const authorize = body.authorize !== false; // default authorize on explicit publish
    const { admin, post, companyId } = access;

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    if (isLiveUatPost(post)) {
      return apiError(
        "Publishing is blocked for UAT campaigns. Creatives may be reviewed in Content Workspace, but social publish stays disabled.",
        403
      );
    }

    if (post.gate2_status !== "approved") {
      return apiError("Creative must be approved before publishing.", 400);
    }

    if (post.pipeline_stage === "rejected") {
      return apiError("Rejected posts cannot be published.", 400);
    }

    try {
      assertPublishingAllowed();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Publishing disabled.";
      return apiError(message, 403);
    }

    const { validatePostAtCheckpoint } = await import(
      "@/lib/overstock/validation"
    );
    const prePublishValidation = await validatePostAtCheckpoint({
      post,
      checkpoint: "pre_publish",
      persistHold: true,
    });
    if (prePublishValidation.blocked) {
      return apiError(
        `Publish blocked — content placed on hold: ${prePublishValidation.summary}`,
        409,
        { validation: prePublishValidation }
      );
    }

    let scheduledAt = post.scheduled_at;
    if (authorize || !scheduledAt) {
      if (immediate) {
        scheduledAt = new Date().toISOString();
      } else if (body.scheduledAt) {
        scheduledAt = body.scheduledAt;
      } else if (!scheduledAt) {
        try {
          scheduledAt = await calculateScheduledAt(
            post.company_id,
            post.platform
          );
        } catch {
          const fallback = new Date();
          fallback.setDate(fallback.getDate() + 1);
          fallback.setHours(9, 0, 0, 0);
          scheduledAt = fallback.toISOString();
        }
      }

      const { error: authError } = await admin
        .from("posts")
        .update({
          scheduled_at: scheduledAt,
          pipeline_stage: "ready",
          updated_at: new Date().toISOString(),
        })
        .eq("id", params.id)
        .eq("company_id", companyId)
        .eq("gate2_status", "approved");

      if (authError) {
        return apiError(authError.message, 500);
      }
    }

    const refreshed = {
      ...post,
      scheduled_at: scheduledAt,
      gate2_status: "approved" as const,
    };

    if (!isPublishAuthorized(refreshed)) {
      return apiError(
        "Publication is not authorized. Approve the creative, then authorize or schedule publication.",
        400
      );
    }

    const result = await publishPost(
      params.id,
      immediate ? { immediate: true } : undefined
    );

    await writeAuditLog({
      actorEmail: access.sessionUser.email,
      actorRole: access.sessionUser.role,
      action: "post.published",
      entityType: "post",
      entityId: post.id,
      metadata: {
        platform: post.platform,
        immediate,
        scheduled_at: scheduledAt,
        zernio_post_id: result.zernio_post_id ?? null,
      },
    });

    return apiSuccess({
      ok: true,
      postId: post.id,
      zernio_post_id: result.zernio_post_id,
      demoMode: isDemoMode(),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to publish post.";
    return apiError(message, 500);
  }
}
