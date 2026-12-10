import { describe, expect, it } from "vitest";

import { storyboardV2Schema } from "@/lib/video/programmatic/v2/types";
import { validateStoryboard } from "@/lib/video/programmatic/v2/validate";

const base = {
  version: 2 as const,
  id: "test",
  objective: "Test",
  concept: "Test concept",
  audience: "Drivers",
  style: "Commercial",
  aspectRatio: "9:16" as const,
  width: 720 as const,
  height: 1280 as const,
  durationTargetSeconds: 12,
  brand: {
    name: "Tropical Battery",
    primary: "#C8102E",
    accent: "#F5A000",
    dark: "#111111",
    logoAssetId: "brand-logo",
  },
  assets: [
    { id: "brand-logo", path: "public/tbc-logo.png", kind: "brand_logo" as const },
    {
      id: "finished",
      path: "reports/phase2-final/battery_spotlight_9x16.jpg",
      kind: "finished_ad" as const,
    },
    {
      id: "clean",
      path: "reports/phase2-creative-tests/battery_spotlight_9x16-original.png",
      kind: "product_png" as const,
    },
  ],
  scenes: [] as unknown[],
  cta: "Find a branch",
  audioRef: null,
};

describe("validateStoryboard V2", () => {
  it("rejects finished advertisements as backgrounds", () => {
    const board = storyboardV2Schema.parse({
      ...base,
      scenes: [
        {
          id: "s1",
          durationSeconds: 4,
          transitionOut: "fade",
          message: "Bad background",
          layers: [
            {
              id: "bg",
              type: "background",
              zIndex: 0,
              assetId: "finished",
              bounds: { x: 0, y: 0, w: 1, h: 1 },
              lockToSafeZone: false,
              animation: { profile: "none", start: 0 },
            },
            {
              id: "h",
              type: "headline",
              zIndex: 10,
              text: "Power for the road",
              bounds: { x: 0.1, y: 0.6, w: 0.8, h: 0.12 },
              maxFontPx: 40,
              minFontPx: 24,
              maxLines: 2,
              animation: { profile: "fade_in", start: 0, end: 2 },
            },
          ],
        },
        {
          id: "s2",
          durationSeconds: 4,
          transitionOut: "fade",
          message: "Second",
          layers: [
            {
              id: "bg",
              type: "background",
              zIndex: 0,
              fill: "#111111",
              bounds: { x: 0, y: 0, w: 1, h: 1 },
              lockToSafeZone: false,
              animation: { profile: "none", start: 0 },
            },
            {
              id: "h",
              type: "headline",
              zIndex: 10,
              text: "Ready when you are",
              bounds: { x: 0.1, y: 0.6, w: 0.8, h: 0.12 },
              animation: { profile: "fade_in", start: 0, end: 2 },
            },
          ],
        },
      ],
    });

    const report = validateStoryboard(board);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "finished_ad_background")).toBe(
      true
    );
  });

  it("accepts clean product background gradients with safe type", () => {
    const board = storyboardV2Schema.parse({
      ...base,
      scenes: [
        {
          id: "s1",
          durationSeconds: 4,
          transitionOut: "fade",
          message: "Built for the roads you drive",
          layers: [
            {
              id: "bg",
              type: "background",
              zIndex: 0,
              gradient: { from: "#222", to: "#000", angleDeg: 180 },
              bounds: { x: 0, y: 0, w: 1, h: 1 },
              lockToSafeZone: false,
              animation: { profile: "none", start: 0 },
            },
            {
              id: "product",
              type: "product",
              zIndex: 5,
              assetId: "clean",
              bounds: { x: 0.15, y: 0.25, w: 0.7, h: 0.4 },
              animation: { profile: "product_reveal", start: 0.2, end: 1.2 },
            },
            {
              id: "h",
              type: "headline",
              zIndex: 10,
              text: "Built for the roads you drive",
              bounds: { x: 0.1, y: 0.68, w: 0.8, h: 0.12 },
              maxFontPx: 42,
              minFontPx: 26,
              maxLines: 2,
              animation: { profile: "text_reveal", start: 0.5, end: 2.2 },
            },
          ],
        },
        {
          id: "s2",
          durationSeconds: 4,
          transitionOut: "fade",
          message: "Find a branch",
          layers: [
            {
              id: "bg",
              type: "background",
              zIndex: 0,
              fill: "#111111",
              bounds: { x: 0, y: 0, w: 1, h: 1 },
              lockToSafeZone: false,
              animation: { profile: "none", start: 0 },
            },
            {
              id: "h",
              type: "headline",
              zIndex: 10,
              text: "Power you can trust",
              bounds: { x: 0.1, y: 0.6, w: 0.8, h: 0.12 },
              animation: { profile: "fade_in", start: 0, end: 2 },
            },
          ],
        },
      ],
    });

    expect(validateStoryboard(board).ok).toBe(true);
  });
});
