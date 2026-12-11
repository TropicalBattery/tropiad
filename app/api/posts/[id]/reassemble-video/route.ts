import { apiError, apiSuccess } from "@/lib/api/response";
import {
  demoAutomationPausedMessage,
  isDemoMode,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import {
  isVideoProductionEnabled,
  videoUnavailableMessage,
} from "@/lib/creative/capabilities";
import {
  enqueueCinematicVideoReassemblyJob,
  triggerVideoWorkerBestEffort,
} from "@/lib/video/cinematic/enqueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: { id: string };
};

/**
 * Safe, zero-additional-provider-cost reassembly endpoint for already-generated
 * cinematic video advertisements.
 *
 * Reuses the persisted storyboard, all succeeded Kie.ai clips, reference images,
 * per-scene narration WAVs, and licensed music — zero Claude, Cloudflare, or
 * Kie.ai calls. Preserves the existing live video_url/image_url on ads.posts
 * untouched until the corrected replacement passes full technical and visual
 * frame validation.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    if (isPreviewDeployment()) {
      return apiError(previewDeploymentBlockedMessage(), 403);
    }
    if (isDemoMode()) {
      return apiError(
        `Video reassembly is paused in demo mode. ${demoAutomationPausedMessage()}`,
        403
      );
    }
    if (!isVideoProductionEnabled()) {
      return apiError(videoUnavailableMessage(), 403);
    }

    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const { companyId, post } = access;
    if (post.content_type.trim().toLowerCase() !== "video") {
      return apiError(
        "Zero-cost video reassembly applies only to video posts.",
        400
      );
    }

    let sourceJobId: string | undefined;
    try {
      const body = (await request.json()) as { sourceJobId?: unknown } | null;
      if (typeof body?.sourceJobId === "string" && body.sourceJobId.trim()) {
        sourceJobId = body.sourceJobId.trim();
      }
    } catch {
      // Optional JSON body
    }

    const queued = await enqueueCinematicVideoReassemblyJob({
      postId: post.id,
      companyId,
      sourceJobId,
      runId: post.run_id ?? null,
    });

    triggerVideoWorkerBestEffort();

    return apiSuccess({
      jobId: queued.jobId,
      sourceJobId: queued.sourceJobId,
      reusedClipsCount: queued.reusedClipsCount,
      paidProviderCalls: 0,
      preservedExistingVideoUrl: post.video_url ?? null,
      message:
        "Zero-cost cinematic video reassembly queued. Existing advertisement remains preserved until the replacement passes validation.",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to queue video reassembly.";
    return apiError(message, 400);
  }
}
