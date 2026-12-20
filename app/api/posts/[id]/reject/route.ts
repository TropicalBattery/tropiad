import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { writeAuditLog } from "@/lib/audit/log";
import {
  canFinalApprove,
  canReview,
  FINAL_APPROVER_REQUIRED_MESSAGE,
  REVIEWER_REQUIRED_MESSAGE,
} from "@/lib/auth/roles";

type RouteContext = {
  params: {
    id: string;
  };
};

const rejectBodySchema = z
  .object({
    gate: z.enum(["gate1", "gate2"]),
    reasons: z.array(z.string()).default([]),
    freeText: z.string().optional(),
  })
  .superRefine((body, context) => {
    const hasReasons = body.reasons.length > 0;
    const hasFreeText = Boolean(body.freeText?.trim());

    if (!hasReasons && !hasFreeText) {
      context.addIssue({
        code: "custom",
        message: "At least one reason or free text is required.",
        path: ["reasons"],
      });
    }
  });

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const parsed = rejectBodySchema.safeParse(await request.json());

    if (!parsed.success) {
      const message =
        parsed.error.issues[0]?.message ?? "Invalid rejection payload.";
      return apiError(message, 400);
    }

    const { gate, reasons, freeText } = parsed.data;

    const role = access.sessionUser.role;
    if (gate === "gate1" && !canReview(role)) {
      return apiError(REVIEWER_REQUIRED_MESSAGE, 403);
    }
    if (gate === "gate2" && !canFinalApprove(role)) {
      return apiError(FINAL_APPROVER_REQUIRED_MESSAGE, 403);
    }

    const { admin, post, companyId } = access;
    const now = new Date().toISOString();

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    const {
      isControlledWorkspaceUatPost,
      liveUatWorkspaceBlockedMessage,
    } = await import("@/lib/phase3-uat/workspace-access");
    const liveUat = isLiveUatPost(post);
    const controlledWorkspaceUat = liveUat
      ? await isControlledWorkspaceUatPost(post)
      : false;
    if (liveUat && !controlledWorkspaceUat) {
      return apiError(liveUatWorkspaceBlockedMessage("rejected"), 403);
    }

    const postUpdates =
      gate === "gate1"
        ? {
            gate1_status: "rejected",
            pipeline_stage: "rejected",
            gate1_reviewed_at: now,
            updated_at: now,
          }
        : {
            gate2_status: "rejected",
            pipeline_stage: "rejected",
            gate2_reviewed_at: now,
            updated_at: now,
          };

    const { data: updatedPost, error: updateError } = await admin
      .from("posts")
      .update(postUpdates)
      .eq("id", params.id)
      .eq("company_id", companyId)
      .select("*")
      .single();

    if (updateError || !updatedPost) {
      return apiError(updateError?.message ?? "Failed to reject post.", 500);
    }

    const { error: feedbackError } = await admin
      .from("rejection_feedback")
      .insert({
        company_id: post.company_id,
        post_id: params.id,
        gate,
        reasons,
        free_text: freeText?.trim() ? freeText.trim() : null,
        concept_snapshot: post.concept,
        caption_snapshot: post.caption,
      });

    if (feedbackError) {
      return apiError(feedbackError.message, 500);
    }

    await writeAuditLog({
      actorEmail: access.sessionUser.email,
      actorRole: access.sessionUser.role,
      action: gate === "gate1" ? "post.gate1_rejected" : "post.gate2_rejected",
      entityType: "post",
      entityId: updatedPost.id,
      metadata: {
        gate: gate === "gate1" ? 1 : 2,
        platform: updatedPost.platform,
        reasons,
      },
    });

    return apiSuccess({
      success: true,
      post: updatedPost,
      message:
        gate === "gate1"
          ? controlledWorkspaceUat
            ? "Idea rejected. It remains in this controlled UAT campaign history."
            : "Idea rejected."
          : controlledWorkspaceUat
            ? "Creative rejected. Publishing stays blocked for this UAT campaign."
            : "Creative rejected.",
      controlledWorkspaceUat,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to reject post.";
    return apiError(message, 500);
  }
}
