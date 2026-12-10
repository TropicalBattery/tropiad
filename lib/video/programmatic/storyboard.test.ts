import { describe, expect, it } from "vitest";

import {
  buildVideoStoryboard,
  estimateStoryboardDurationSeconds,
} from "@/lib/video/programmatic/storyboard";

describe("video storyboard", () => {
  it("builds a validated product showcase storyboard from workflow inputs", () => {
    const board = buildVideoStoryboard({
      profile: "product_showcase",
      scenes: [
        { headline: "Built for Jamaican roads", imageRef: "/a.jpg" },
        { headline: "Sealed reliability", imageRef: "/b.jpg", role: "product" },
        { headline: "Visit us today", imageRef: "/c.jpg" },
      ],
    });
    expect(board.profile).toBe("product_showcase");
    expect(board.scenes).toHaveLength(3);
    expect(board.scenes[0].role).toBe("intro");
    expect(board.scenes[2].role).toBe("cta");
    expect(estimateStoryboardDurationSeconds(board)).toBeGreaterThan(5);
  });

  it("rejects undersized scene lists", () => {
    expect(() =>
      buildVideoStoryboard({
        profile: "educational",
        scenes: [{ headline: "Only one", imageRef: "/a.jpg" }],
      })
    ).toThrow(/at least two scenes/i);
  });
});
