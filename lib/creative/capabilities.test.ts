import { afterEach, describe, expect, it } from "vitest";

import {
  coerceContentTypeForIdeation,
  isCarouselProductionEnabled,
  isVideoProductionEnabled,
} from "@/lib/creative/capabilities";

const ORIGINAL = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe("creative capabilities", () => {
  it("defaults video and carousel off", () => {
    delete process.env.CREATIVE_VIDEO_ENABLED;
    delete process.env.CREATIVE_CAROUSEL_ENABLED;
    expect(isVideoProductionEnabled()).toBe(false);
    expect(isCarouselProductionEnabled()).toBe(false);
  });

  it("coerces disabled video/carousel ideation to Image", () => {
    process.env.CREATIVE_VIDEO_ENABLED = "false";
    process.env.CREATIVE_CAROUSEL_ENABLED = "false";
    expect(coerceContentTypeForIdeation("Video")).toBe("Image");
    expect(coerceContentTypeForIdeation("Carousel")).toBe("Image");
    expect(coerceContentTypeForIdeation("Image")).toBe("Image");
  });

  it("preserves enabled types", () => {
    process.env.CREATIVE_VIDEO_ENABLED = "true";
    process.env.CREATIVE_CAROUSEL_ENABLED = "true";
    expect(coerceContentTypeForIdeation("Video")).toBe("Video");
    expect(coerceContentTypeForIdeation("Carousel")).toBe("Carousel");
  });
});
