import fs from "fs";
import path from "path";

import { isVideoProductionEnabled } from "@/lib/creative/capabilities";
import {
  validateEncodedMp4,
  validateThumbnailJpeg,
} from "@/lib/video/programmatic/media-validate";
import { renderStoryboardV3 } from "@/lib/video/programmatic/v3/render";
import {
  storyboardV2Schema,
  type ProgrammaticVideoJobState,
  type StoryboardV2,
} from "@/lib/video/programmatic/v2/types";

export type VideoRenderJob = {
  id: string;
  postId: string;
  companyId: string;
  state: ProgrammaticVideoJobState;
  storyboard: StoryboardV2;
  engine: "v3";
  createdAt: string;
  updatedAt: string;
  error?: string | null;
  outputPath?: string | null;
  thumbPath?: string | null;
  contactSheetPath?: string | null;
  storageUpload?: {
    status: "mocked" | "skipped" | "uploaded";
    path?: string | null;
  };
  mediaValidation?: Record<string, unknown> | null;
  metrics?: Record<string, unknown> | null;
};

/** In-memory job store + single-flight lock (DB claim used when migration applied). */
const jobs = new Map<string, VideoRenderJob>();
let activeRenders = 0;
const MAX_CONCURRENT = 1;
const RENDER_DEADLINE_MS = 120_000;

export class VideoRenderError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "VideoRenderError";
  }
}

function touch(job: VideoRenderJob, patch: Partial<VideoRenderJob>) {
  const next = {
    ...job,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  jobs.set(job.id, next);
  return next;
}

export function getVideoRenderJob(id: string): VideoRenderJob | null {
  return jobs.get(id) ?? null;
}

export function listVideoRenderJobs(): VideoRenderJob[] {
  return Array.from(jobs.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
}

/**
 * Queue a local V3 render from a validated StoryboardV2.
 * Production HTTP paths stay gated by CREATIVE_VIDEO_ENABLED.
 * Local fixture/scripts may pass `forceLocal: true`.
 */
export async function enqueueVideoRenderJob(params: {
  postId: string;
  companyId: string;
  storyboard: unknown;
  outDir: string;
  root?: string;
  forceLocal?: boolean;
  mockStoragePath?: string | null;
  fps?: number;
}): Promise<VideoRenderJob> {
  if (!params.forceLocal && !isVideoProductionEnabled()) {
    throw new VideoRenderError(
      "disabled",
      "CREATIVE_VIDEO_ENABLED is false — production video generation remains disabled."
    );
  }

  if (activeRenders >= MAX_CONCURRENT) {
    throw new VideoRenderError(
      "busy",
      "Another video render is already running. Retry when it completes."
    );
  }

  // One active in-memory job per post (mirrors DB partial unique intent).
  const existingJobs = Array.from(jobs.values());
  for (let i = 0; i < existingJobs.length; i += 1) {
    const existing = existingJobs[i];
    if (
      existing.postId === params.postId &&
      existing.state !== "ready" &&
      existing.state !== "failed"
    ) {
      throw new VideoRenderError(
        "busy",
        `Post ${params.postId} already has an active video render job.`
      );
    }
  }

  const storyboard = storyboardV2Schema.parse(params.storyboard);
  const id = `vrj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  let job: VideoRenderJob = {
    id,
    postId: params.postId,
    companyId: params.companyId,
    state: "pending",
    storyboard,
    engine: "v3",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    error: null,
    outputPath: null,
    thumbPath: null,
    contactSheetPath: null,
    storageUpload: { status: "skipped", path: null },
    mediaValidation: null,
    metrics: null,
  };
  jobs.set(id, job);

  activeRenders += 1;
  job = touch(job, { state: "composing_scenes" });

  const workRoot = path.join(params.outDir, "_jobs", id);
  fs.mkdirSync(workRoot, { recursive: true });

  const deadline = Date.now() + RENDER_DEADLINE_MS;

  try {
    job = touch(job, { state: "rendering" });
    const result = await renderStoryboardV3({
      board: storyboard,
      root: params.root ?? process.cwd(),
      outDir: workRoot,
      fps: params.fps ?? 30,
    });

    if (Date.now() > deadline) {
      throw new VideoRenderError(
        "timeout",
        `Render exceeded ${RENDER_DEADLINE_MS}ms budget.`
      );
    }

    if (!result.ok) {
      throw new VideoRenderError(
        "validation_failed",
        result.rejectedReason ?? "Composition validation failed."
      );
    }

    job = touch(job, { state: "validating" });
    if (!result.outputMp4 || !fs.existsSync(result.outputMp4)) {
      throw new VideoRenderError("encode_missing", "MP4 output was not produced.");
    }

    const fadeBudget = 0.4 * Math.max(0, storyboard.scenes.length - 1);
    const expectDuration =
      storyboard.scenes.reduce((a, s) => a + s.durationSeconds, 0) - fadeBudget;
    const media = validateEncodedMp4({
      filePath: result.outputMp4,
      expectWidth: storyboard.width,
      expectHeight: storyboard.height,
      expectFps: params.fps ?? 30,
      expectDurationSeconds: expectDuration,
    });
    if (!media.ok) {
      throw new VideoRenderError(
        "media_invalid",
        `Encoded media failed validation: ${media.issues.join("; ")}`
      );
    }

    const finalMp4 = path.join(params.outDir, `${storyboard.id}.mp4`);
    fs.copyFileSync(result.outputMp4, finalMp4);
    let finalThumb: string | null = null;
    let finalSheet: string | null = null;
    if (result.thumbPath && fs.existsSync(result.thumbPath)) {
      const thumbCheck = validateThumbnailJpeg(result.thumbPath);
      if (!thumbCheck.ok) {
        throw new VideoRenderError(
          "thumb_invalid",
          thumbCheck.issues.join("; ")
        );
      }
      finalThumb = path.join(params.outDir, `${storyboard.id}-thumb.jpg`);
      fs.copyFileSync(result.thumbPath, finalThumb);
    }
    if (result.contactSheetPath && fs.existsSync(result.contactSheetPath)) {
      finalSheet = path.join(params.outDir, `${storyboard.id}-contact.jpg`);
      fs.copyFileSync(result.contactSheetPath, finalSheet);
    }

    job = touch(job, { state: "uploading" });
    const storageUpload = params.mockStoragePath
      ? { status: "mocked" as const, path: params.mockStoragePath }
      : { status: "skipped" as const, path: null };

    try {
      fs.rmSync(workRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }

    job = touch(job, {
      state: "ready",
      outputPath: finalMp4,
      thumbPath: finalThumb,
      contactSheetPath: finalSheet,
      storageUpload,
      mediaValidation: media,
      metrics: result.metrics ?? null,
      error: null,
    });
    return job;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Video render failed unexpectedly.";
    const code = err instanceof VideoRenderError ? err.code : "render_failed";
    job = touch(job, {
      state: "failed",
      error: `${code}: ${message}`,
    });
    try {
      fs.rmSync(workRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw err instanceof VideoRenderError
      ? err
      : new VideoRenderError("render_failed", message);
  } finally {
    activeRenders = Math.max(0, activeRenders - 1);
  }
}

/** Test helper — clear in-memory jobs between suites. */
export function __resetVideoRenderJobsForTests() {
  jobs.clear();
  activeRenders = 0;
}
