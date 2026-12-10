import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: { id: string };
};

/**
 * Archive a post (hides it from the active Content Workspace).
 * Sets archived_at / archived_by. If the Phase 3 column is not migrated yet,
 * the update fails with a clear message instead of silently succeeding.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id, "content.archive");
    if (!access.ok) {
      return access.response;
    }

    const { admin, post, companyId, sessionUser } = access;

    const { isLiveUatPost } = await import("@/lib/live-uat/isolation");
    const {
      isControlledWorkspaceUatPost,
      liveUatWorkspaceBlockedMessage,
    } = await import("@/lib/phase3-uat/workspace-access");
    if (isLiveUatPost(post) && !(await isControlledWorkspaceUatPost(post))) {
      return apiError(liveUatWorkspaceBlockedMessage("archived"), 403);
    }

    const now = new Date().toISOString();
    const attempt = await admin
      .from("posts")
      .update({
        archived_at: now,
        archived_by: sessionUser.id,
        updated_at: now,
      })
      .eq("id", params.id)
      .eq("company_id", companyId)
      .select("*")
      .single();

    if (
      attempt.error &&
      /archived_at|archived_by/i.test(attempt.error.message)
    ) {
      // Migration not applied yet — transitional: archive is unavailable.
      return apiError(
        "Archive is not available until the Phase 3 migration is applied.",
        409
      );
    }

    if (attempt.error || !attempt.data) {
      return apiError(attempt.error?.message ?? "Failed to archive post.", 500);
    }

    return apiSuccess({
      post: attempt.data,
      message: "Content archived.",
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to archive post.";
    return apiError(message, 500);
  }
}
