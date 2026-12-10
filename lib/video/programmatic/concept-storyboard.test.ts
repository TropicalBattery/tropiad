import { describe, expect, it } from "vitest";

import { buildStoryboardFromMarketingConcept } from "@/lib/video/programmatic/concept-storyboard";

describe("buildStoryboardFromMarketingConcept", () => {
  it("builds festive Grand Market scenes from the marketing concept", () => {
    const board = buildStoryboardFromMarketingConcept({
      concept:
        "__PHASE24_VAL_UAT__ Short-form video celebrating Grand Market and Boxing Day night culture in Jamaica.",
    });
    expect(board.id).toBe("gm-boxing-day");
    expect(board.scenes[0]?.layers.some((l) => l.type === "headline")).toBe(
      true
    );
    const headlines = board.scenes.map(
      (s) => s.layers.find((l) => l.type === "headline")?.text
    );
    expect(headlines.join(" ")).toMatch(/Grand Market|Boxing Day|vibes/i);
    expect(headlines.join(" ")).not.toMatch(/Ready before you leave/i);
  });

  it("builds accurate educational power-system scenes for fuel-efficiency concepts", () => {
    const board = buildStoryboardFromMarketingConcept({
      concept:
        "__PHASE24_VAL_UAT__ Educational motion-graphics video explaining the connection between battery health and fuel efficiency",
    });
    expect(board.id).toBe("edu-battery-system");
    const text = board.scenes
      .flatMap((s) => s.layers.map((l) => l.text ?? ""))
      .join(" ");
    expect(text).toMatch(/charging demand|starts strong|battery health/i);
    expect(text).not.toMatch(/directly affects how much fuel/i);
    expect(text).not.toMatch(/Heat drains batteries faster/i);
  });
});
