import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { advanceRun } from "@/lib/agents/run-processor";
import { isDemoMode, demoAutomationPausedMessage } from "@/lib/api/demo-mode";

/**
 * Hobby ceiling is 60s. Image poll max wait is 50s so we return a clean
 * timeout instead of being killed. On Pro, raise maxDuration to 300 and
 * IMAGE_POLL_MAX_WAIT_MS accordingly.
 */
export const maxDuration = 60;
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

    const { admin, post, companyId } = access;
    const now = new Date().toISOString();

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    const liveUat = isLiveUatPost(post);

    if (body.gate === 1) {
      if (liveUat) {
        return apiError(
          "Live UAT concepts must be approved in /live-uat (not the production Approve queue).",
          403
        );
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

      if (updatedPost.run_id && !isDemoMode()) {
        void advanceRun(updatedPost.run_id).catch((err) => {
          console.error("[approve] advanceRun error:", err);
        });
      }

      return apiSuccess({
        post: updatedPost,
        message: isDemoMode()
          ? `Gate 1 approved. ${demoAutomationPausedMessage()}`
          : "Gate 1 approved.",
        demoMode: isDemoMode(),
      });
    }

    if (liveUat) {
      return apiError(
        "Live UAT safety guard: Gate 2 approve/publish is blocked for Live UAT posts. Review them in /live-uat only.",
        403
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

    return apiSuccess({
      post: updatedPost,
      message: isDemoMode()
        ? `Creative approved. Publishing remains blocked in demo mode. ${demoAutomationPausedMessage()}`
        : "Creative approved. Use Authorize publication or Schedule to publish.",
      published: false,
      demoMode: isDemoMode(),
    });
  } catch (error) {
    console.error("[approve] FATAL:", error);
    const message =
      error instanceof Error ? error.message : "Failed to approve post.";
    return apiError(message, 500);
  }
}
