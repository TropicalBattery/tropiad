import { requireAdminSession } from "@/lib/admin/require-admin";
import { apiError, apiSuccess } from "@/lib/api/response";
import {
  advanceLiveUatPost,
  approveLiveUatConcept,
  getCloudflareProbeStatus,
  getLiveUatStatus,
  rejectLiveUatForRetry,
  repairLiveUatBriefsFromArtifact,
  resumeLiveUatSession,
  retryLiveUatImageOnly,
  startLiveUatSession,
} from "@/lib/live-uat/orchestrator";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await requireAdminSession();
    if (!session) {
      return apiError("Unauthorized.", 401);
    }
    const status = await getLiveUatStatus();
    return apiSuccess(status);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return apiError(message, 500);
  }
}

type Body = {
  action?:
    | "start"
    | "resume"
    | "approve"
    | "advance"
    | "reject_retry"
    | "retry_advance"
    | "retry_image"
    | "repair_briefs"
    | "probe_cloudflare";
  postId?: string;
  feedback?: string;
};

export async function POST(request: Request) {
  try {
    const session = await requireAdminSession();
    if (!session) {
      return apiError("Unauthorized.", 401);
    }

    const body = (await request.json()) as Body;
    switch (body.action) {
      case "start": {
        const liveSession = await startLiveUatSession();
        return apiSuccess({
          session: liveSession,
          message: "Live UAT trend + ideation complete.",
        });
      }
      case "resume": {
        const liveSession = await resumeLiveUatSession();
        return apiSuccess({
          session: liveSession,
          message:
            "Live UAT resume complete (local recovery preferred; otherwise claude_retry).",
        });
      }
      case "approve": {
        if (!body.postId) return apiError("postId required.", 400);
        const post = await approveLiveUatConcept(body.postId);
        return apiSuccess({ post, message: "Gate 1 approved." });
      }
      case "advance": {
        if (!body.postId) return apiError("postId required.", 400);
        const post = await advanceLiveUatPost(body.postId, false);
        return apiSuccess({
          post,
          message: "Caption + visual production complete.",
        });
      }
      case "reject_retry": {
        if (!body.postId) return apiError("postId required.", 400);
        const post = await rejectLiveUatForRetry(
          body.postId,
          body.feedback?.trim() || "Live UAT retry requested"
        );
        return apiSuccess({ post, message: "Marked for retry." });
      }
      case "retry_advance": {
        if (!body.postId) return apiError("postId required.", 400);
        const post = await advanceLiveUatPost(body.postId, true);
        return apiSuccess({ post, message: "Retry production complete." });
      }
      case "retry_image": {
        if (!body.postId) return apiError("postId required.", 400);
        const post = await retryLiveUatImageOnly(body.postId);
        return apiSuccess({
          post,
          message:
            "Image-only retry complete (reused visual prompt; Cloudflare primary).",
        });
      }
      case "repair_briefs": {
        const result = await repairLiveUatBriefsFromArtifact();
        return apiSuccess({
          ...result,
          message: "Creative briefs repaired from raw artifact (no API calls).",
        });
      }
      case "probe_cloudflare": {
        const probe = await getCloudflareProbeStatus();
        return apiSuccess({
          probe,
          message: "Cloudflare read-only probe complete.",
        });
      }
      default:
        return apiError("Unknown action.", 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status =
      /blocked|authorized|budget exhausted|local-development|already consumed|already has concepts/i.test(
        message
      )
        ? 403
        : 500;
    return apiError(message, status);
  }
}
