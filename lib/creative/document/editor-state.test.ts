import { describe, expect, it } from "vitest";

import { buildCreativeDocumentFromLayout } from "@/lib/creative/document/factory";
import {
  applyCreativeEditorMutation,
  commitCreativeHistory,
  createCreativeHistory,
  preserveProductAspect,
  redoCreativeHistory,
  undoCreativeHistory,
} from "@/lib/creative/document/editor-state";
import type { BrandConfig } from "@/lib/supabase/types";

const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";
const PHOTO_ID = "31fc8074-d9cf-40ef-952e-11ebc4fb29b0";

const BRAND = {
  company_id: COMPANY_ID,
  primary_color: "#E32726",
  secondary_color: "#212222",
  accent_color: "#0047BA",
  logo_url: null,
} as BrandConfig;

function sampleDocument() {
  return buildCreativeDocumentFromLayout({
    companyId: COMPANY_ID,
    brandConfig: BRAND,
    companyName: "Tropical Battery",
    layoutId: "product_spotlight",
    aspectRatio: "1:1",
    productionMode: "protected_product",
    headline: "Power You Can Trust",
    supportingText: "Authentic product photography.",
    callToAction: "Find a Branch",
    verifiedProductFacts: ["SKU 96MA807"],
    product: {
      id: PHOTO_ID,
      sku: "96MA807",
      name: "96MA807",
      url: "https://example.test/product.png",
    },
    source: "manual",
  });
}

describe("Creative Center editor state", () => {
  it("keeps undo/redo on CreativeDocument snapshots rather than Konva JSON", () => {
    const original = sampleDocument();
    const edited = applyCreativeEditorMutation(original, {
      type: "text",
      layerId: original.layers.find((layer) => layer.type === "headline")!.id,
      text: "Start Strong This Week",
    });
    const history = commitCreativeHistory(createCreativeHistory(original), edited);
    expect(history.present.copy.headline).toBe("Start Strong This Week");
    const undone = undoCreativeHistory(history);
    expect(undone.present.copy.headline).toBe("Power You Can Trust");
    const redone = redoCreativeHistory(undone);
    expect(redone.present.copy.headline).toBe("Start Strong This Week");
    expect(JSON.stringify(redone.present)).not.toContain("konva");
  });

  it("preserves product aspect ratio when resizing and keeps the logo locked", () => {
    const document = sampleDocument();
    const product = document.layers.find((layer) => layer.type === "product")!;
    const resized = preserveProductAspect(product.box, {
      ...product.box,
      w: product.box.w * 0.8,
      h: product.box.h * 0.5,
    });
    expect(resized.w / resized.h).toBeCloseTo(product.box.w / product.box.h, 5);

    const moved = applyCreativeEditorMutation(document, {
      type: "box",
      layerId: product.id,
      box: { ...product.box, x: product.box.x + 20, w: product.box.w * 0.8, h: 40 },
    });
    const nextProduct = moved.layers.find((layer) => layer.type === "product")!;
    expect(nextProduct.box.x).toBe(product.box.x + 20);
    expect(nextProduct.box.w / nextProduct.box.h).toBeCloseTo(
      product.box.w / product.box.h,
      5
    );

    const logo = document.layers.find((layer) => layer.type === "logo")!;
    expect(logo.locked).toBe(true);
    const logoMove = applyCreativeEditorMutation(document, {
      type: "box",
      layerId: logo.id,
      box: { ...logo.box, x: logo.box.x + 40 },
    });
    expect(logoMove.layers.find((layer) => layer.type === "logo")!.box.x).toBe(logo.box.x);
  });

  it("rebuilds canvas geometry when the aspect ratio changes", () => {
    const document = sampleDocument();
    const next = applyCreativeEditorMutation(document, {
      type: "aspect",
      aspectRatio: "4:5",
    });
    expect(next.aspectRatio).toBe("4:5");
    expect(next.canvas).toEqual({ width: 1080, height: 1350 });
    const background = next.layers.find((layer) => layer.type === "background")!;
    expect(background.box).toEqual({ x: 0, y: 0, w: 1080, h: 1350 });
    const product = next.layers.find((layer) => layer.type === "product")!;
    expect(product.box.y + product.box.h).toBeLessThanOrEqual(1350);
    for (const layer of next.layers) {
      expect(Number.isInteger(layer.box.x)).toBe(true);
      expect(Number.isInteger(layer.box.y)).toBe(true);
      expect(Number.isInteger(layer.box.w)).toBe(true);
      expect(Number.isInteger(layer.box.h)).toBe(true);
    }
  });
});
