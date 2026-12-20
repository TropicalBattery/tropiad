import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { kickAdvanceRun } from "@/lib/agents/run-advancement";
import { writeAuditLog } from "@/lib/audit/log";
import {
  canFinalApprove,
  canReview,
  FINAL_APPROVER_REQUIRED_MESSAGE,
  REVIEWER_REQUIRED_MESSAGE,
} from "@/lib/auth/roles";
import {
  isDemoMode,
  demoAutomationPausedMessage,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";

/**
 * Vercel Pro ceiling for Gate 1/Gate 2 approval & post-approval production kickoff.
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

type RouteContext = {
  params: {
    id: string;
  };
};

type ApproveBody = {
  gate?: 1 | 2;
  /**
   * @deprecated Gate 2 no longer publishes. Use POST /api/posts/[id]/publish
   * or /authorize-publish. Ignored if present.
   */
  publishNow?: boolean;
};

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const body = (await request.json()) as ApproveBody;

    if (body.gate !== 1 && body.gate !== 2) {
      return apiError("gate must be 1 or 2.", 400);
    }

    const role = access.sessionUser.role;
    if (body.gate === 1 && !canReview(role)) {
      return apiError(REVIEWER_REQUIRED_MESSAGE, 403);
    }
    if (body.gate === 2 && !canFinalApprove(role)) {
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

    if (body.gate === 1) {
      if (liveUat && !controlledWorkspaceUat) {
        return apiError(liveUatWorkspaceBlockedMessage("approved"), 403);
      }
      const { validatePostAtCheckpoint } = await import(
        "@/lib/overstock/validation"
      );
      const validation = await validatePostAtCheckpoint({
        post,
        checkpoint: "gate1_approval",
        persistHold: true,
      });
      if (validation.blocked) {
        return apiError(
          `Concept placed on hold before Gate 1 approval: ${validation.summary}`,
          409,
          { validation }
        );
      }

      // Block authentic product advertisement production until a confirmed active
      // product photograph is linked (no fabricated product packaging).
      if (!controlledWorkspaceUat) {
        const [{ evaluatePostPhotoReadiness }, { data: companyPhotos }, { data: companyRow }] =
          await Promise.all([
            import("@/lib/products/photo-readiness"),
            admin
              .from("product_photos")
              .select(
                "id, name, sku, suggested_sku, match_status, active, role, photo_url, optimized_url, thumbnail_url"
              )
              .eq("company_id", companyId),
            admin
              .from("companies")
              .select("slug")
              .eq("id", companyId)
              .maybeSingle(),
          ]);

        const readiness = evaluatePostPhotoReadiness({
          post: post as unknown as Parameters<
            typeof evaluatePostPhotoReadiness
          >[0]["post"],
          photos: (companyPhotos ?? []) as unknown as Parameters<
            typeof evaluatePostPhotoReadiness
          >[0]["photos"],
          companySlug: companyRow?.slug ?? "tropical-battery",
        });

        if (readiness.blocksProduction) {
          return apiError(
            `${readiness.label}: ${readiness.message}`,
            409,
            {
              code: "product_photo_not_ready",
              photoReadiness: readiness,
            }
          );
        }
      }

      const { data: updatedPost, error: updateError } = await admin
        .from("posts")
        .update({
          gate1_status: "approved",
          pipeline_stage: "ideation",
          gate1_reviewed_at: now,
        })
        .eq("id", params.id)
        .eq("company_id", companyId)
        .select("*")
        .single();

      if (updateError || !updatedPost) {
        return apiError(updateError?.message ?? "Failed to approve concept.", 500);
      }

      await writeAuditLog({
        actorEmail: access.sessionUser.email,
        actorRole: access.sessionUser.role,
        action: "post.gate1_approved",
        entityType: "post",
        entityId: updatedPost.id,
        metadata: { gate: 1, platform: updatedPost.platform },
      });

      if (updatedPost.run_id && !isDemoMode() && !isPreviewDeployment()) {
        // kickAdvanceRun persists via post eligibility + deferred retries when
        // the run lock is held (prevents stalled approved concepts).
        kickAdvanceRun(updatedPost.run_id);
      }

      return apiSuccess({
        post: updatedPost,
        message: isPreviewDeployment()
          ? `Gate 1 approved. ${previewDeploymentBlockedMessage()}`
          : isDemoMode()
            ? `Gate 1 approved. ${demoAutomationPausedMessage()}`
            : controlledWorkspaceUat
              ? "Idea approved. Production will continue in Content Workspace. Publishing stays blocked for this UAT campaign."
              : "Gate 1 approved.",
        demoMode: isDemoMode(),
        previewBlocked: isPreviewDeployment(),
        controlledWorkspaceUat,
        validationWarning:
          validation.status === "warning" ? validation.summary : null,
      });
    }

    if (liveUat && !controlledWorkspaceUat) {
      return apiError(liveUatWorkspaceBlockedMessage("approved"), 403);
    }

    const { validatePostAtCheckpoint } = await import(
      "@/lib/overstock/validation"
    );
    const gate2Validation = await validatePostAtCheckpoint({
      post,
      checkpoint: "gate2_approval",
      persistHold: true,
    });
    if (gate2Validation.blocked) {
      return apiError(
        `Creative placed on hold before Gate 2 approval: ${gate2Validation.summary}`,
        409,
        { validation: gate2Validation }
      );
    }

    // Creative approval only — never sets scheduled_at, never calls Zernio.
    const { data: updatedPost, error: updateError } = await admin
      .from("posts")
      .update({
        gate2_status: "approved",
        pipeline_stage: "ready",
        gate2_reviewed_at: now,
        // Ensure creative approval alone cannot authorize publication.
        scheduled_at: null,
      })
      .eq("id", params.id)
      .eq("company_id", companyId)
      .select("*")
      .single();

    if (updateError || !updatedPost) {
      return apiError(updateError?.message ?? "Failed to approve post.", 500);
    }

    await writeAuditLog({
      actorEmail: access.sessionUser.email,
      actorRole: access.sessionUser.role,
      action: "post.gate2_approved",
      entityType: "post",
      entityId: updatedPost.id,
      metadata: { gate: 2, platform: updatedPost.platform },
    });

    return apiSuccess({
      post: updatedPost,
      message: isDemoMode()
        ? `Creative approved. Publishing remains blocked in demo mode. ${demoAutomationPausedMessage()}`
        : controlledWorkspaceUat
          ? "Creative approved. Publication authorization remains blocked for this controlled UAT campaign."
          : "Creative approved. Use Authorize publication or Schedule to publish.",
      published: false,
      demoMode: isDemoMode(),
      controlledWorkspaceUat,
      validationWarning:
        gate2Validation.status === "warning" ? gate2Validation.summary : null,
    });
  } catch (error) {
    console.error("[approve] FATAL:", error);
    const message =
      error instanceof Error ? error.message : "Failed to approve post.";
    return apiError(message, 500);
  }
}
