import { calculateScheduledAt } from "@/lib/agents/calculate-scheduled-at";
import {
  buildPublicationAuthorizationUpdate,
  isPublishAuthorized,
} from "@/lib/agents/publish-authorization";
import { publishPost } from "@/lib/agents/scheduler";
import {
  assertPublishingAllowed,
  demoAutomationPausedMessage,
  isPreviewDeployment,
  isPublishingEnabled,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { writeAuditLog } from "@/lib/audit/log";
import { canFinalApprove, FINAL_APPROVER_REQUIRED_MESSAGE } from "@/lib/auth/roles";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

type RouteContext = {
  params: { id: string };
};

type Body = {
  scheduleOnly?: boolean;
  publishNow?: boolean;
  scheduledAt?: string;
};

async function applyAuthorizationUpdate(
  admin: ReturnType<
    typeof import("@/lib/supabase/admin").createAdminClient
  >,
  params: {
    postId: string;
    companyId: string;
    userId: string;
    scheduledAt: string;
    status: "authorized" | "scheduled";
  }
) {
  const full = buildPublicationAuthorizationUpdate({
    userId: params.userId,
    scheduledAt: params.scheduledAt,
    status: params.status,
  });

  const attempt = await admin
    .from("posts")
    .update(full)
    .eq("id", params.postId)
    .eq("company_id", params.companyId)
    .eq("gate2_status", "approved")
    .select("*")
    .single();

  if (
    attempt.error &&
    /publish_authorized|publication_authorization/i.test(attempt.error.message)
  ) {
    // Migration not applied yet — transitional scheduled_at-only path.
    return admin
      .from("posts")
      .update({
        scheduled_at: params.scheduledAt,
        pipeline_stage: "ready",
        updated_at: new Date().toISOString(),
      })
      .eq("id", params.postId)
      .eq("company_id", params.companyId)
      .eq("gate2_status", "approved")
      .select("*")
      .single();
  }

  return attempt;
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(
      params.id,
      "publication.authorize"
    );
    if (!access.ok) {
      return access.response;
    }

    if (!canFinalApprove(access.sessionUser.role)) {
      return apiError(FINAL_APPROVER_REQUIRED_MESSAGE, 403);
    }

    const body = (await request.json().catch(() => ({}))) as Body;
    const { admin, post, companyId, sessionUser } = access;

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    if (isLiveUatPost(post)) {
      return apiError(
        "Publication authorization is blocked for UAT campaigns. Review creatives in Content Workspace; social publishing stays disabled.",
        403
      );
    }

    if (post.gate2_status !== "approved") {
      return apiError("Approve the creative before authorizing publication.", 400);
    }

    if (
      post.pipeline_stage !== "ready" &&
      post.pipeline_stage !== "awaiting_connection"
    ) {
      return apiError(
        `Post pipeline stage "${post.pipeline_stage}" cannot be authorized for publication.`,
        400
      );
    }

    if (isPreviewDeployment()) {
      return apiError(previewDeploymentBlockedMessage(), 403);
    }

    if (!isPublishingEnabled()) {
      return apiError(
        `Cannot authorize publication while publishing is disabled. ${demoAutomationPausedMessage()}`,
        403
      );
    }

    const { validatePostAtCheckpoint } = await import(
      "@/lib/overstock/validation"
    );
    const validation = await validatePostAtCheckpoint({
      post,
      checkpoint: "publication_authorization",
      persistHold: true,
    });
    if (validation.blocked) {
      return apiError(
        `Publication authorization blocked — content placed on hold: ${validation.summary}`,
        409,
        { validation }
      );
    }

    let scheduledAt = body.scheduledAt ?? null;
    if (!scheduledAt) {
      if (body.publishNow) {
        scheduledAt = new Date().toISOString();
      } else {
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
    }

    const { data: updated, error } = await applyAuthorizationUpdate(admin, {
      postId: params.id,
      companyId,
      userId: sessionUser.id,
      scheduledAt,
      status: body.publishNow ? "authorized" : "scheduled",
    });

    if (error || !updated) {
      return apiError(error?.message ?? "Failed to authorize publication.", 500);
    }

    if (body.scheduleOnly || !body.publishNow) {
      return apiSuccess({
        post: updated,
        authorized: true,
        published: false,
        message:
          "Publication authorized and scheduled. Creative approval alone did not publish.",
      });
    }

    try {
      assertPublishingAllowed();
      if (!isPublishAuthorized(updated)) {
        return apiError("Authorization incomplete.", 500);
      }
      const result = await publishPost(params.id, { immediate: true });
      await writeAuditLog({
        actorEmail: sessionUser.email,
        actorRole: sessionUser.role,
        action: "post.published",
        entityType: "post",
        entityId: post.id,
        metadata: {
          platform: post.platform,
          immediate: true,
          source: "authorize_publish",
          zernio_post_id: result.zernio_post_id ?? null,
        },
      });
      return apiSuccess({
        post: updated,
        authorized: true,
        published: true,
        zernio_post_id: result.zernio_post_id,
        message: "Publication authorized and published now.",
      });
    } catch (publishError) {
      const message =
        publishError instanceof Error
          ? publishError.message
          : "Authorized, but publishing failed.";
      return apiSuccess({
        post: updated,
        authorized: true,
        published: false,
        publishError: message,
        message: `Publication authorized, but Zernio publish failed: ${message}`,
      });
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to authorize publication.";
    return apiError(message, 500);
  }
}
