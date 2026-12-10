import { describe, expect, it } from "vitest";

import {
  buildProductionProgress,
  buildProductionProgressSnapshot,
  isVideoProductionStalled,
  productionStagesForFormat,
} from "@/lib/production/progress";

describe("production progress", () => {
  it("returns V3 video stages without generic placeholders", () => {
    const stages = productionStagesForFormat("Video");
    expect(stages).toContain("preparing_storyboard");
    expect(stages).toContain("selecting_assets");
    expect(stages).toContain("composing_scenes");
    expect(stages).toContain("rendering_video");
    expect(stages).toContain("validating_media");
    expect(stages).toContain("uploading_media");
    expect(stages).not.toContain("generating_video");
    expect(stages).not.toContain("preparing");
  });

  it("returns format-specific stages for image and carousel", () => {
    expect(productionStagesForFormat("Carousel")).toContain(
      "producing_carousel_slides"
    );
    expect(productionStagesForFormat("Image")).toContain("composing_artwork");
    expect(productionStagesForFormat("Video")).toContain("preparing_storyboard");
  });

  it("marks ready when pipeline is ready", () => {
    const stages = buildProductionProgress({
      contentType: "Image",
      pipelineStage: "ready",
      uxStatus: "ready_for_review",
    });
    expect(stages.every((s) => s.complete)).toBe(true);
  });

  it("shows carousel producing stage while producing", () => {
    const stages = buildProductionProgress({
      contentType: "Carousel",
      pipelineStage: "producing",
      uxStatus: "generating",
      hasCaption: true,
      gate1Approved: true,
    });
    const active = stages.find((s) => s.active);
    expect(active?.id).toBe("producing_carousel_slides");
  });

  it("maps approved video with no caption to Queued", () => {
    const stages = buildProductionProgress({
      contentType: "Video",
      pipelineStage: "ideation",
      uxStatus: "waiting",
      gate1Approved: true,
      hasCaption: false,
    });
    const active = stages.find((s) => s.active);
    expect(active?.id).toBe("queued");
  });

  it("maps render job states onto V3 pipeline stages", () => {
    expect(
      buildProductionProgress({
        contentType: "Video",
        pipelineStage: "visual",
        uxStatus: "generating",
        gate1Approved: true,
        hasCaption: true,
        hasStoryboard: true,
        jobState: "composing_scenes",
      }).find((s) => s.active)?.id
    ).toBe("composing_scenes");

    expect(
      buildProductionProgress({
        contentType: "Video",
        pipelineStage: "visual",
        uxStatus: "generating",
        gate1Approved: true,
        hasCaption: true,
        hasStoryboard: true,
        jobState: "rendering",
      }).find((s) => s.active)?.id
    ).toBe("rendering_video");

    expect(
      buildProductionProgress({
        contentType: "Video",
        pipelineStage: "visual",
        uxStatus: "generating",
        gate1Approved: true,
        hasCaption: true,
        hasStoryboard: true,
        jobState: "uploading",
      }).find((s) => s.active)?.id
    ).toBe("uploading_media");
  });

  it("detects stalled video after Gate 1 with no progress", () => {
    const reviewedAt = "2026-12-08T22:42:18.556Z";
    expect(
      isVideoProductionStalled({
        contentType: "Video",
        gate1Status: "approved",
        pipelineStage: "ideation",
        caption: null,
        gate1ReviewedAt: reviewedAt,
        nowMs: Date.parse(reviewedAt) + 120_000,
      })
    ).toBe(true);
  });

  it("builds a stalled snapshot with recovery guidance", () => {
    const reviewedAt = "2026-12-08T22:42:18.556Z";
    const snapshot = buildProductionProgressSnapshot({
      contentType: "Video",
      pipelineStage: "ideation",
      uxStatus: "waiting",
      gate1Status: "approved",
      gate1ReviewedAt: reviewedAt,
      caption: null,
      nowMs: Date.parse(reviewedAt) + 180_000,
    });
    expect(snapshot.health).toBe("stalled");
    expect(snapshot.activeStageId).toBe("stalled");
    expect(snapshot.currentOperation).toMatch(/never started/i);
    expect(snapshot.recoveryHint).toMatch(/re-trigger/i);
    expect(snapshot.elapsedMs).toBe(180_000);
  });
});
