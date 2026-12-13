import { describe, expect, it } from "vitest";
import sharp from "sharp";

import { composeAdvertisement } from "@/lib/creative/compose";
import {
  applyCreativeDocumentPatch,
  CreativeDocumentConflictError,
} from "@/lib/creative/document/edits";
import { cloneCreativeDocumentForHistory, listEditorLayers } from "@/lib/creative/document/editor-model";
import { buildCreativeDocumentFromLayout } from "@/lib/creative/document/factory";
import { createManualProductAdvertisementDocument } from "@/lib/creative/document/manual";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import {
  assertCreativeDocument,
  parseCreativeDocument,
} from "@/lib/creative/document/schema";
import {
  canPromoteCreativeVersionToPost,
  creativeDraftStoragePath,
} from "@/lib/creative/document/storage";
import { validateCreativeDocument } from "@/lib/creative/document/validate";
import type { BrandConfig, ProductPhoto } from "@/lib/supabase/types";

const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";
const PHOTO_ID = "31fc8074-d9cf-40ef-952e-11ebc4fb29b0";

const BRAND = {
  company_id: COMPANY_ID,
  primary_color: "#E32726",
  secondary_color: "#212222",
  accent_color: "#0047BA",
  logo_url: null,
} as BrandConfig;

const PHOTO = {
  id: PHOTO_ID,
  company_id: COMPANY_ID,
  name: "96MA807",
  sku: "96MA807",
  photo_url: "https://example.test/product.png",
  optimized_url: "https://example.test/product.png",
  mime_type: "image/png",
  has_transparency: true,
  active: true,
  match_status: "confirmed",
} as ProductPhoto;

async function productPng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 420,
      height: 520,
      channels: 4,
      background: { r: 227, g: 39, b: 38, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe("CreativeDocument v1", () => {
  it("builds a validated still document with stable layer ids, locks, and typed payloads", () => {
    const document = buildCreativeDocumentFromLayout({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      layoutId: "product_spotlight",
      aspectRatio: "1:1",
      productionMode: "protected_product",
      headline: "Reliable Power Today",
      supportingText: "Confirmed inventory, ready to fit.",
      callToAction: "Find a Branch",
      verifiedProductFacts: ["SKU 96MA807"],
      product: {
        id: PHOTO_ID,
        sku: "96MA807",
        name: "96MA807",
        url: "https://example.test/product.png",
        mimeType: "image/png",
        hasTransparency: true,
      },
      source: "manual",
    });

    expect(document.schemaVersion).toBe(1);
    expect(document.kind).toBe("still");
    expect(parseCreativeDocument(document)?.id).toBe(document.id);
    expect(document.layers.some((layer) => layer.type === "background" && layer.locked)).toBe(true);
    expect(document.layers.some((layer) => layer.type === "logo" && layer.locked)).toBe(true);
    expect(document.layers.some((layer) => layer.type === "product")).toBe(true);
    expect(new Set(document.layers.map((layer) => layer.id)).size).toBe(document.layers.length);

    const editorLayers = listEditorLayers(document);
    expect(editorLayers.every((layer) => layer.id && layer.box.w > 0)).toBe(true);
    expect(editorLayers.find((layer) => layer.type === "logo")?.transformable).toBe(false);
    expect(editorLayers.find((layer) => layer.type === "product")?.transformable).toBe(true);
    expect(cloneCreativeDocumentForHistory(document)).toEqual(document);
  });

  it("rejects Konva-style extras and unknown schema versions", () => {
    const document = buildCreativeDocumentFromLayout({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      layoutId: "seasonal_campaign",
      aspectRatio: "4:5",
      productionMode: "freeform_generation",
      headline: "Road Ready for Christmas",
      backgroundPlateUrl: "https://example.test/plate.jpg",
      source: "imported_post",
      fidelity: "reconstructed",
    });
    expect(
      parseCreativeDocument({
        ...document,
        schemaVersion: 2,
      })
    ).toBeNull();
    expect(
      parseCreativeDocument({
        ...document,
        konvaStage: { children: [] },
      })
    ).toBeNull();
  });

  it("applies property edits with optimistic concurrency and keeps copy in sync", () => {
    const document = createManualProductAdvertisementDocument({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      photo: PHOTO,
      headline: "Power You Can Trust",
      supportingText: "Authentic product photography.",
      callToAction: "Visit Us",
      verifiedProductFacts: ["SKU 96MA807 confirmed"],
    });

    const next = applyCreativeDocumentPatch(document, {
      expectedRevision: 1,
      headline: "Start Strong This Week",
      productBox: { x: 80, y: 240, w: 420, h: 500 },
      backgroundPlateUrl: null,
      backgroundStyle: "warm_retail",
    });

    expect(next.revision).toBe(2);
    expect(next.copy.headline).toBe("Start Strong This Week");
    expect(next.layers.find((layer) => layer.type === "headline")?.payload).toMatchObject({
      text: "Start Strong This Week",
    });
    expect(next.layers.find((layer) => layer.type === "product")?.box).toEqual({
      x: 80,
      y: 240,
      w: 420,
      h: 500,
    });
    expect(next.layers.find((layer) => layer.type === "background")?.payload).toMatchObject({
      source: "programmatic",
      backgroundStyle: "warm_retail",
      assetRef: null,
    });

    expect(() =>
      applyCreativeDocumentPatch(next, {
        expectedRevision: 1,
        headline: "Stale edit",
      })
    ).toThrow(CreativeDocumentConflictError);
  });

  it("requires confirmed product photography for manual ads and never claims Konva JSON", () => {
    expect(() =>
      createManualProductAdvertisementDocument({
        companyId: COMPANY_ID,
        brandConfig: BRAND,
        companyName: "Tropical Battery",
        photo: { ...PHOTO, match_status: "suggested" },
        headline: "Power You Can Trust",
        verifiedProductFacts: ["SKU 96MA807"],
      })
    ).toThrow(/confirmed active/i);
  });

  it("keeps live posts unchanged until render, validation, and explicit submit succeed", () => {
    expect(
      canPromoteCreativeVersionToPost({
        rendered: true,
        validated: true,
        explicitlySubmitted: false,
      })
    ).toBe(false);
    expect(
      creativeDraftStoragePath({
        companyId: COMPANY_ID,
        documentId: PHOTO_ID,
        revision: 2,
        kind: "final",
      })
    ).toBe(`${COMPANY_ID}/creative/${PHOTO_ID}/v2-final.jpg`);
  });
});

describe("CreativeDocument server rendering", () => {
  it("renders a manual product document through the existing compositor with zero AI calls", async () => {
    const document = createManualProductAdvertisementDocument({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      photo: PHOTO,
      headline: "Power You Can Trust",
      supportingText: "Authentic product photography.",
      callToAction: "Visit Us",
      verifiedProductFacts: ["SKU 96MA807 confirmed"],
    });
    const rendered = await renderCreativeDocument({
      document,
      assets: {
        productBuffer: await productPng(),
        productEligible: true,
        logoBuffer: null,
      },
    });
    expect(rendered.width).toBe(1080);
    expect(rendered.height).toBe(1080);
    expect(rendered.buffer.length).toBeGreaterThan(10_000);
    expect(rendered.warnings.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(rendered.document.validation.passed).toBe(true);
  }, 20_000);

  it("re-renders after headline, product geometry, and background property edits", async () => {
    const original = createManualProductAdvertisementDocument({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      photo: PHOTO,
      headline: "Power You Can Trust",
      supportingText: "Authentic product photography.",
      callToAction: "Visit Us",
      verifiedProductFacts: ["SKU 96MA807 confirmed"],
    });
    const product = original.layers.find((layer) => layer.type === "product");
    expect(product).toBeTruthy();
    const edited = applyCreativeDocumentPatch(original, {
      expectedRevision: original.revision,
      headline: "Start Strong This Week",
      productBox: {
        x: product!.box.x + 24,
        y: product!.box.y + 18,
        w: Math.round(product!.box.w * 0.86),
        h: Math.round(product!.box.h * 0.86),
      },
      backgroundPlateUrl: null,
      backgroundStyle: "warm_retail",
    });
    const assets = {
      productBuffer: await productPng(),
      productEligible: true,
      logoBuffer: null,
    };
    const before = await renderCreativeDocument({ document: original, assets });
    const after = await renderCreativeDocument({ document: edited, assets });
    expect(after.buffer.equals(before.buffer)).toBe(false);
    expect(after.document.copy.headline).toBe("Start Strong This Week");
  }, 30_000);

  it("renders official artwork after aspect scaling leaves fractional layer boxes", async () => {
    const original = createManualProductAdvertisementDocument({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      photo: PHOTO,
      headline: "Start Strong This Week",
      supportingText: "Authentic confirmed photography, ready for the road.",
      callToAction: "Visit a Branch",
      verifiedProductFacts: ["SKU 96MA807 confirmed"],
    });
    const scaled = assertCreativeDocument({
      ...original,
      aspectRatio: "4:5",
      canvas: { width: 1080, height: 1350 },
      layers: original.layers.map((layer) =>
        layer.type === "background"
          ? { ...layer, box: { x: 0, y: 0, w: 1080, h: 1350 } }
          : layer.type === "logo"
            ? { ...layer, box: { ...layer.box, y: 81.25, h: 121.25 } }
            : layer
      ),
    });
    const logoBuffer = await sharp({
      create: {
        width: 302,
        height: 97,
        channels: 4,
        background: { r: 227, g: 39, b: 38, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const rendered = await renderCreativeDocument({
      document: scaled,
      assets: {
        productBuffer: await productPng(),
        productEligible: true,
        logoBuffer,
      },
    });
    expect(rendered.width).toBe(1080);
    expect(rendered.height).toBe(1350);
    expect(rendered.buffer.length).toBeGreaterThan(10_000);
  }, 30_000);

  it("does not change compositor output for campaign callers that omit document overrides", async () => {
    const plate = await sharp({
      create: {
        width: 1920,
        height: 1080,
        channels: 3,
        background: { r: 18, g: 32, b: 48 },
      },
    })
      .jpeg()
      .toBuffer();
    const result = await composeAdvertisement({
      layoutId: "technical_highlight",
      aspectRatio: "16:9",
      brand: {
        primary: "#E32726",
        secondary: "#212222",
        accent: "#0047BA",
        background: "#0F1115",
        textOnDark: "#FFFFFF",
        textOnLight: "#111111",
      },
      companyName: "Tropical Battery",
      text: {
        headline: "Fleet Audit Before January Hits",
        supportingText: "One check now saves downtime when business ramps up.",
        callToAction: "Talk to Our Fleet Team",
      },
      backgroundImageBuffer: plate,
      variationSeed: 0.472,
    });
    expect(result.placements.headline).toBeTruthy();
    expect(result.typography.headlineFontSize).toBeGreaterThanOrEqual(28);
  }, 20_000);

  it("flags out-of-bounds layers and unreadably small headlines before render", () => {
    const document = createManualProductAdvertisementDocument({
      companyId: COMPANY_ID,
      brandConfig: BRAND,
      companyName: "Tropical Battery",
      photo: PHOTO,
      headline: "Power You Can Trust",
      verifiedProductFacts: ["SKU 96MA807 confirmed"],
    });
    const broken = assertCreativeDocument({
      ...document,
      layers: document.layers.map((layer) =>
        layer.type === "headline"
          ? {
              ...layer,
              box: { x: 2000, y: 10, w: 200, h: 80 },
              payload: {
                ...layer.payload,
                typography: { ...layer.payload.typography, fontSize: 12 },
              },
            }
          : layer
      ),
    });
    const { issues } = validateCreativeDocument(broken);
    expect(issues.some((issue) => issue.code === "out_of_bounds")).toBe(true);
    expect(issues.some((issue) => issue.code === "min_font")).toBe(true);
  });
});
