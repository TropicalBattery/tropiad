import { describe, expect, it } from "vitest";

import {
  buildProductionProgress,
  productionStagesForFormat,
} from "@/lib/production/progress";

describe("production progress", () => {
  it("returns format-specific stages without percentages", () => {
    expect(productionStagesForFormat("Carousel")).toContain(
      "producing_carousel_slides"
    );
    expect(productionStagesForFormat("Video")).toContain("generating_video");
    expect(productionStagesForFormat("Image")).toContain("generating_artwork");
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
    });
    const active = stages.find((s) => s.active);
    expect(active?.id).toBe("producing_carousel_slides");
  });
});
