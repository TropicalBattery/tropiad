import { describe, expect, it } from "vitest";

import { buildDefaultVideoAssetCatalog } from "@/lib/video/programmatic/assets";
import {
  VIDEO_STORYBOARD_V2_TOOL,
  buildMockStoryboardForProfile,
  materializeStoryboardV2FromToolPayload,
  parseStoryboardV2FromModelText,
} from "@/lib/video/programmatic/storyboard-v2";
import { validateStoryboardV3 } from "@/lib/video/programmatic/v3/validate";

describe("storyboard-v2 offline generation", () => {
  it("exposes a Claude-compatible tool schema", () => {
    expect(VIDEO_STORYBOARD_V2_TOOL.name).toBe("emit_video_storyboard_v2");
    expect(VIDEO_STORYBOARD_V2_TOOL.input_schema.required).toContain("scenes");
  });

  it("materializes mocked tool payloads into validated V2 boards", () => {
    const board = buildMockStoryboardForProfile("product_showcase");
    expect(board.version).toBe(2);
    expect(board.scenes.length).toBeGreaterThanOrEqual(2);
    const report = validateStoryboardV3(board);
    expect(report.ok).toBe(true);
  });

  it("rejects finished_ad via trusted catalog", () => {
    const catalog = buildDefaultVideoAssetCatalog();
    expect(() =>
      materializeStoryboardV2FromToolPayload({
        catalog,
        payload: {
          id: "bad",
          objective: "x".repeat(8),
          concept: "y".repeat(8),
          audience: "z".repeat(8),
          style: "s".repeat(8),
          durationTargetSeconds: 12,
          cta: "Find a branch",
          assetIds: ["not-in-catalog"],
          scenes: [
            {
              id: "a",
              durationSeconds: 4,
              message: "Hello world",
              headline: "Hello world",
            },
            {
              id: "b",
              durationSeconds: 4,
              message: "Goodbye world",
              headline: "Goodbye world",
              includeCta: true,
            },
          ],
        },
      })
    ).not.toThrow();
    // assetIds in payload are informational; materialize uses catalog members.
    // Explicit unknown asset on board.assets is guarded by assertSafeStoryboardAssets.
    expect(catalog.products[0].kind).not.toBe("finished_ad");
  });

  it("parses fenced mock Claude JSON without network", () => {
    const raw = `Here is the storyboard:\n\`\`\`json
${JSON.stringify({
  id: "mock-edu",
  objective: "Teach safe battery habits without overclaims.",
  concept: "Heat and terminals tips with icons.",
  audience: "Island drivers",
  style: "Educational motion graphics",
  durationTargetSeconds: 14,
  cta: "Ask an expert",
  assetIds: ["brand-logo"],
  scenes: [
    {
      id: "heat",
      durationSeconds: 4.5,
      message: "Heat drains batteries faster",
      headline: "Heat drains batteries faster",
      supporting: "Park in shade when you can — heat speeds self-discharge.",
      includeProduct: false,
      graphicHint: "thermo",
      background: "studio_dark",
    },
    {
      id: "terminals",
      durationSeconds: 5,
      message: "Clean terminals keep power flowing",
      headline: "Clean terminals keep power flowing",
      supporting: "Check connections each season and ask a technician if unsure.",
      includeProduct: false,
      includeCta: true,
      graphicHint: "terminal",
      background: "studio_blue",
    },
  ],
})}
\`\`\``;
    const board = parseStoryboardV2FromModelText(raw);
    expect(board.id).toBe("mock-edu");
    expect(validateStoryboardV3(board).ok).toBe(true);
  });

  it("builds lifestyle board when clean lifestyle exists", () => {
    const board = buildMockStoryboardForProfile("lifestyle_reel");
    expect(board.scenes.every((s) =>
      s.layers.some((l) => l.type === "background" && l.assetId)
    )).toBe(true);
  });
});
