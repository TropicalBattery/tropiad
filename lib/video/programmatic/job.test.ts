import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, describe, expect, it } from "vitest";

import {
  __resetVideoRenderJobsForTests,
  enqueueVideoRenderJob,
  VideoRenderError,
} from "@/lib/video/programmatic/job";
import { buildMockStoryboardForProfile } from "@/lib/video/programmatic/storyboard-v2";
import { isVideoProductionEnabled } from "@/lib/creative/capabilities";

describe("programmatic video job (V3)", () => {
  afterEach(() => {
    __resetVideoRenderJobsForTests();
  });

  it("stays disabled without forceLocal when production flag is off", async () => {
    expect(isVideoProductionEnabled()).toBe(false);
    await expect(
      enqueueVideoRenderJob({
        postId: "p1",
        companyId: "c1",
        storyboard: buildMockStoryboardForProfile("educational"),
        outDir: path.join(os.tmpdir(), "tropiad-video-job-test"),
      })
    ).rejects.toMatchObject({ code: "disabled" } satisfies Partial<VideoRenderError>);
  });

  it("renders a short educational board with forceLocal", async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tropiad-v3-job-"));
    const board = buildMockStoryboardForProfile("educational");
    const job = await enqueueVideoRenderJob({
      postId: "preview-video",
      companyId: "preview",
      storyboard: board,
      outDir,
      forceLocal: true,
      mockStoragePath: "mock://post-media/preview-video.mp4",
    });
    expect(job.state).toBe("ready");
    expect(job.engine).toBe("v3");
    expect(job.outputPath && fs.existsSync(job.outputPath)).toBe(true);
    expect(job.storageUpload?.status).toBe("mocked");
    expect(job.mediaValidation && (job.mediaValidation as { ok: boolean }).ok).toBe(
      true
    );
  }, 120_000);
});
