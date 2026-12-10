import { isVideoProductionEnabled } from "@/lib/creative/capabilities";
import type { VideoStoryboard } from "@/lib/video/programmatic/types";
import { estimateStoryboardDurationSeconds } from "@/lib/video/programmatic/storyboard";
import {
  enqueueVideoRenderJob,
  type VideoRenderJob,
} from "@/lib/video/programmatic/job";
import type { StoryboardV2 } from "@/lib/video/programmatic/v2/types";

export type ProgrammaticRenderRequest = {
  postId: string;
  companyId: string;
  storyboard: VideoStoryboard | StoryboardV2;
  /** Absolute or cwd-relative output directory for local renders. */
  outputDir?: string;
  /** Local scripts / acceptance only — bypasses CREATIVE_VIDEO_ENABLED. */
  forceLocal?: boolean;
  mockStoragePath?: string | null;
};

export type ProgrammaticRenderResult = {
  status: "disabled" | "queued_local" | "ready" | "failed" | "unsupported_runtime";
  message: string;
  estimatedDurationSeconds: number;
  storyboardProfile: string;
  job?: VideoRenderJob;
};

/**
 * Production entrypoint for programmatic video.
 * Storyboard version 2 layers render via the V3 FFmpeg engine when explicitly
 * forceLocal or CREATIVE_VIDEO_ENABLED. Production remains disabled by default.
 */
export async function requestProgrammaticVideoRender(
  request: ProgrammaticRenderRequest
): Promise<ProgrammaticRenderResult> {
  const isV2 =
    typeof request.storyboard === "object" &&
    request.storyboard !== null &&
    "version" in request.storyboard &&
    (request.storyboard as { version?: number }).version === 2;

  if (isV2) {
    const board = request.storyboard as StoryboardV2;
    const estimatedDurationSeconds = board.scenes.reduce(
      (acc, scene) => acc + scene.durationSeconds,
      0
    );

    if (!request.forceLocal && !isVideoProductionEnabled()) {
      return {
        status: "disabled",
        message:
          "Programmatic video V3 is implemented but CREATIVE_VIDEO_ENABLED is false.",
        estimatedDurationSeconds,
        storyboardProfile: board.id,
      };
    }

    try {
      const job = await enqueueVideoRenderJob({
        postId: request.postId,
        companyId: request.companyId,
        storyboard: board,
        outDir:
          request.outputDir ??
          `${process.cwd()}/reports/phase3-acceptance/video-v3`,
        forceLocal: request.forceLocal === true,
        mockStoragePath: request.mockStoragePath ?? null,
        fps: 30,
      });
      return {
        status: job.state === "ready" ? "ready" : "failed",
        message:
          job.state === "ready"
            ? "Local V3 render completed."
            : job.error ?? "Render failed.",
        estimatedDurationSeconds,
        storyboardProfile: board.id,
        job,
      };
    } catch (err) {
      return {
        status: "failed",
        message: err instanceof Error ? err.message : "Render failed.",
        estimatedDurationSeconds,
        storyboardProfile: board.id,
      };
    }
  }

  const v1 = request.storyboard as VideoStoryboard;
  const estimatedDurationSeconds = estimateStoryboardDurationSeconds(v1);

  if (!isVideoProductionEnabled()) {
    return {
      status: "disabled",
      message:
        "Programmatic video is prepared but CREATIVE_VIDEO_ENABLED is false. Production generation remains disabled.",
      estimatedDurationSeconds,
      storyboardProfile: v1.profile,
    };
  }

  return {
    status: "unsupported_runtime",
    message:
      "Legacy V1 storyboards are not rendered. Supply a V2 layer storyboard for the V3 engine.",
    estimatedDurationSeconds,
    storyboardProfile: v1.profile,
  };
}
