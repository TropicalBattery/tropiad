import { describe, expect, it } from "vitest";
import sharp from "sharp";

import { composeAdvertisement } from "@/lib/creative/compose";
import { designTokensFor } from "@/lib/creative/design-tokens";
import { resolveLayoutGeometry } from "@/lib/creative/layouts";
import { removeEdgeConnectedNearWhite } from "@/lib/creative/product-trim";
import { validateCompositionLayout } from "@/lib/creative/validate-layout";

describe("layout validation — supporting vs facts", () => {
  it("flags supporting/feature-list collision that previously reported zero errors", () => {
    const geometry = resolveLayoutGeometry({
      layoutId: "technical_highlight",
      aspectRatio: "4:5",
      variationSeed: 0.7,
      backgroundOverride: "dark_industrial",
    });
    const tokens = designTokensFor("4:5");

    // Recreate the Phase 2.1 false-negative: measured multiline supporting
    // overlapping the static fact panel band.
    const supporting = {
      x: geometry.supporting!.x,
      y: geometry.supporting!.y,
      w: geometry.supporting!.w,
      h: 120,
    };
    const facts = {
      x: geometry.factPanel!.x,
      y: geometry.supporting!.y + 20,
      w: geometry.factPanel!.w,
      h: 140,
    };

    const issues = validateCompositionLayout({
      geometry,
      tokens,
      placements: {
        headline: geometry.headline,
        supporting,
        facts,
        cta: geometry.cta,
      },
      headlineText: "Built for Caribbean roads",
      supportingText: "Trusted batteries for everyday driving across long routes.",
      callToAction: "Find a branch",
      facts: [
        "Ask about the right fitment",
        "Professional advice in store",
        "Serving drivers across Jamaica",
      ],
      hasLogo: true,
    });

    expect(
      issues.some(
        (i) =>
          i.severity === "error" &&
          i.code === "text_collision" &&
          /supporting copy and feature list/i.test(i.message)
      )
    ).toBe(true);
  });

  it("compose stacks multiline supporting above feature bullets without collision errors", async () => {
    const product = await sharp({
      create: {
        width: 400,
        height: 520,
        channels: 4,
        background: { r: 40, g: 40, b: 40, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const result = await composeAdvertisement({
      layoutId: "technical_highlight",
      aspectRatio: "4:5",
      variationSeed: 0.7,
      backgroundOverride: "dark_industrial",
      companyName: "Tropical Battery",
      brand: {
        primary: "#C8102E",
        secondary: "#1A1A1A",
        accent: "#F5A623",
        background: "#0B0D11",
        textOnDark: "#FFFFFF",
        textOnLight: "#111111",
      },
      text: {
        headline: "Built for Caribbean roads",
        supportingText:
          "Trusted batteries for everyday driving, weekend trips, and stop-start city traffic.",
        callToAction: "Find a branch",
      },
      facts: [
        "Ask about the right fitment",
        "Professional advice in store",
        "Serving drivers across Jamaica",
      ],
      product: {
        buffer: product,
        mimeType: "image/png",
        hasTransparency: true,
      },
    });

    const collisions = result.warnings.filter(
      (w) =>
        w.severity === "error" &&
        (w.code === "text_collision" || w.code === "cta_overlap")
    );
    expect(collisions).toEqual([]);
    expect(result.buffer.length).toBeGreaterThan(1000);
  });
});

describe("JPEG edge-connected matte removal", () => {
  it("clears edge-connected near-white while preserving interior product white", async () => {
    // Dark frame with white studio matte and a white label square inside the product.
    const width = 200;
    const height = 240;
    const raw = Buffer.alloc(width * height * 4, 255);
    for (let y = 40; y < 200; y += 1) {
      for (let x = 50; x < 150; x += 1) {
        const i = (y * width + x) * 4;
        raw[i] = 30;
        raw[i + 1] = 30;
        raw[i + 2] = 30;
        raw[i + 3] = 255;
      }
    }
    // Interior white label — must survive flood-fill from edges.
    for (let y = 90; y < 120; y += 1) {
      for (let x = 80; x < 120; x += 1) {
        const i = (y * width + x) * 4;
        raw[i] = 255;
        raw[i + 1] = 255;
        raw[i + 2] = 255;
        raw[i + 3] = 255;
      }
    }

    const png = await sharp(raw, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();

    const result = await removeEdgeConnectedNearWhite(png, 245);
    const { data, info } = await sharp(result.buffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Corner matte should be transparent.
    expect(data[3]).toBe(0);
    // Interior white label pixel should remain opaque.
    const labelIdx = (100 * info.width + 100) * 4;
    expect(data[labelIdx + 3]).toBeGreaterThan(200);
    expect(data[labelIdx]).toBeGreaterThan(240);
    expect(result.removedRatio).toBeGreaterThan(0.2);
  });
});
