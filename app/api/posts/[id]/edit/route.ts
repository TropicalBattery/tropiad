import { triggerGate2Revision } from "@/lib/api/agents";
import { apiError, apiSuccess } from "@/lib/api/response";
import { isDemoMode, demoAutomationPausedMessage } from "@/lib/api/demo-mode";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { kickAdvanceRun } from "@/lib/agents/run-advancement";
import { writeAuditLog } from "@/lib/audit/log";
import { canReview, REVIEWER_REQUIRED_MESSAGE } from "@/lib/auth/roles";

/** Hobby ceiling is 60s (legacy Hobby default is ~10s without this). */
export const maxDuration = 300;

type RouteContext = {
  params: {
    id: string;
  };
};

type EditBody = {
  gate?: 1 | 2;
  content?: string;
};

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const body = (await request.json()) as EditBody;

    if (body.gate !== 1 && body.gate !== 2) {
      return apiError("gate must be 1 or 2.", 400);
    }

    if (!body.content?.trim()) {
      return apiError("content is required.", 400);
    }

    // Gate 1 edit-and-approve and Gate 2 request-changes are both reviewer actions.
    if (!canReview(access.sessionUser.role)) {
      return apiError(REVIEWER_REQUIRED_MESSAGE, 403);
    }

    const { admin, post, companyId } = access;
    const now = new Date().toISOString();

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    const {
      isControlledWorkspaceUatPost,
      liveUatWorkspaceBlockedMessage,
    } = await import("@/lib/phase3-uat/workspace-access");
    if (isLiveUatPost(post) && !(await isControlledWorkspaceUatPost(post))) {
      return apiError(liveUatWorkspaceBlockedMessage("edited"), 403);
    }

    if (body.gate === 1) {
      const { data, error } = await admin
        .from("posts")
        .update({
          concept: body.content.trim(),
          gate1_status: "approved",
          pipeline_stage: "ideation",
          gate1_reviewed_at: now,
        })
        .eq("id", params.id)
        .eq("company_id", companyId)
        .select("*")
        .single();

      if (error || !data) {
        return apiError(error?.message ?? "Post not found.", 404);
      }

      await writeAuditLog({
        actorEmail: access.sessionUser.email,
        actorRole: access.sessionUser.role,
        action: "post.edited",
        entityType: "post",
        entityId: data.id,
        metadata: { gate: 1, platform: data.platform, gate1_approved: true },
      });

      if (data.run_id && !isDemoMode()) {
        kickAdvanceRun(data.run_id);
      }

      return apiSuccess({
        post: data,
        message: isDemoMode()
          ? `Concept updated and approved. ${demoAutomationPausedMessage()}`
          : "Concept updated and approved.",
        demoMode: isDemoMode(),
      });
    }

    const { data, error } = await admin
      .from("posts")
      .update({
        edit_feedback: body.content.trim(),
        gate2_status: "edit_requested",
        gate2_reviewed_at: now,
        pipeline_stage: "copywriting",
        scheduled_at: null,
      })
      .eq("id", params.id)
      .eq("company_id", companyId)
      .select("*")
      .single();

    if (error || !data) {
      return apiError(error?.message ?? "Post not found.", 404);
    }

    await writeAuditLog({
      actorEmail: access.sessionUser.email,
      actorRole: access.sessionUser.role,
      action: "post.gate2_changes_requested",
      entityType: "post",
      entityId: data.id,
      metadata: { gate: 2, platform: data.platform },
    });

    if (!isDemoMode()) {
      triggerGate2Revision(data);
    }

    return apiSuccess({
      post: data,
      message: isDemoMode()
        ? `Edit request saved. ${demoAutomationPausedMessage()}`
        : "Edit request saved. Caption and visual regeneration started.",
      demoMode: isDemoMode(),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update post.";
    return apiError(message, 500);
  }
}
