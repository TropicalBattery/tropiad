import { z } from "zod";

import {
  assertSafeStoryboardAssets,
  buildDefaultVideoAssetCatalog,
  selectCleanLifestyle,
  selectPrimaryProduct,
  type VideoAssetCatalog,
} from "@/lib/video/programmatic/assets";
import { parseStructuredJson } from "@/lib/agents/structured-json";
import {
  storyboardV2Schema,
  type StoryboardV2,
} from "@/lib/video/programmatic/v2/types";
import { validateStoryboardV3 } from "@/lib/video/programmatic/v3/validate";
import type { VideoProfile } from "@/lib/video/programmatic/types";

/**
 * Claude tool schema for layered StoryboardV2 generation.
 * Used offline with mocked tool payloads — no live Anthropic calls here.
 */
export const VIDEO_STORYBOARD_V2_TOOL = {
  name: "emit_video_storyboard_v2",
  description:
    "Emit a layered 9:16 video storyboard (version 2) with independent background, product, text, logo, graphic, and CTA layers. Use only provided asset ids. Do not invent filesystem paths. Do not make unsupported product performance claims.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "id",
      "objective",
      "concept",
      "audience",
      "style",
      "durationTargetSeconds",
      "cta",
      "scenes",
      "assetIds",
    ],
    properties: {
      id: { type: "string", minLength: 1, maxLength: 64 },
      objective: { type: "string", minLength: 1, maxLength: 200 },
      concept: { type: "string", minLength: 1, maxLength: 280 },
      audience: { type: "string", minLength: 1, maxLength: 160 },
      style: { type: "string", minLength: 1, maxLength: 160 },
      durationTargetSeconds: { type: "number", minimum: 8, maximum: 20 },
      cta: { type: "string", maxLength: 48 },
      assetIds: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 8,
      },
      scenes: {
        type: "array",
        minItems: 2,
        maxItems: 6,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "durationSeconds", "message", "headline"],
          properties: {
            id: { type: "string" },
            durationSeconds: { type: "number", minimum: 1.5, maximum: 8 },
            message: { type: "string", maxLength: 80 },
            headline: { type: "string", maxLength: 80 },
            supporting: { type: "string", maxLength: 120 },
            includeProduct: { type: "boolean" },
            includeCta: { type: "boolean" },
            graphicHint: {
              type: "string",
              enum: ["none", "accent", "thermo", "trip", "charge", "terminal", "step"],
            },
            background: {
              type: "string",
              enum: ["studio_dark", "studio_blue", "brand_red", "lifestyle"],
            },
          },
        },
      },
    },
  },
} as const;

const mockToolPayloadSchema = z.object({
  id: z.string(),
  objective: z.string(),
  concept: z.string(),
  audience: z.string(),
  style: z.string(),
  durationTargetSeconds: z.number(),
  cta: z.string(),
  assetIds: z.array(z.string()).min(1),
  scenes: z
    .array(
      z.object({
        id: z.string(),
        durationSeconds: z.number(),
        message: z.string(),
        headline: z.string(),
        supporting: z.string().optional(),
        includeProduct: z.boolean().optional(),
        includeCta: z.boolean().optional(),
        graphicHint: z
          .enum([
            "none",
            "accent",
            "thermo",
            "trip",
            "charge",
            "terminal",
            "step",
          ])
          .optional(),
        background: z
          .enum(["studio_dark", "studio_blue", "brand_red", "lifestyle"])
          .optional(),
      })
    )
    .min(2),
});

export type MockStoryboardToolPayload = z.infer<typeof mockToolPayloadSchema>;

function gradientFor(
  bg: MockStoryboardToolPayload["scenes"][number]["background"]
): { from: string; to: string; angleDeg: number } | null {
  switch (bg) {
    case "studio_blue":
      return { from: "#1a222c", to: "#080a0d", angleDeg: 200 };
    case "brand_red":
      return { from: "#C8102E", to: "#1a0508", angleDeg: 145 };
    case "lifestyle":
      return null;
    case "studio_dark":
    default:
      return { from: "#2c2c2c", to: "#0b0b0b", angleDeg: 155 };
  }
}

/**
 * Expand a compact Claude tool payload into a full StoryboardV2 using a trusted catalog.
 */
export function materializeStoryboardV2FromToolPayload(params: {
  payload: unknown;
  catalog?: VideoAssetCatalog;
  brandName?: string;
}): StoryboardV2 {
  const catalog = params.catalog ?? buildDefaultVideoAssetCatalog();
  const payload = mockToolPayloadSchema.parse(params.payload);
  const product = selectPrimaryProduct(catalog);
  const lifestyle = selectCleanLifestyle(catalog);

  const assets = [catalog.logo];
  const wantsProduct = payload.scenes.some((s) => s.includeProduct !== false);
  if (wantsProduct) assets.push(product);
  const wantsLifestyle = payload.scenes.some((s) => s.background === "lifestyle");
  if (wantsLifestyle) {
    if (!lifestyle) {
      throw new Error(
        "Lifestyle background requested but no clean lifestyle asset is available."
      );
    }
    assets.push(lifestyle);
  }

  assertSafeStoryboardAssets(assets, catalog);

  const board: StoryboardV2 = {
    version: 2,
    id: payload.id,
    objective: payload.objective,
    concept: payload.concept,
    audience: payload.audience,
    style: payload.style,
    aspectRatio: "9:16",
    width: 720,
    height: 1280,
    durationTargetSeconds: payload.durationTargetSeconds,
    brand: {
      name: params.brandName ?? "Tropical Battery",
      primary: "#C8102E",
      accent: "#F5A000",
      dark: "#111111",
      logoAssetId: catalog.logo.id,
    },
    cta: payload.cta,
    audioRef: null,
    assets,
    scenes: payload.scenes.map((scene, index) => {
      const bg = scene.background ?? (index === payload.scenes.length - 1 ? "brand_red" : "studio_dark");
      const gradient = gradientFor(bg);
      const layers: StoryboardV2["scenes"][number]["layers"] = [
        {
          id: "bg",
          type: "background",
          zIndex: 0,
          bounds: { x: 0, y: 0, w: 1, h: 1 },
          opacity: 1,
          align: "center",
          vAlign: "middle",
          maxLines: 1,
          maxFontPx: 40,
          minFontPx: 20,
          lockToSafeZone: false,
          gradient: gradient ?? undefined,
          assetId: bg === "lifestyle" ? lifestyle?.id : undefined,
          animation: {
            profile: bg === "lifestyle" ? "photo_pan" : "none",
            start: 0,
            panX: bg === "lifestyle" ? 0.03 : undefined,
            panY: bg === "lifestyle" ? -0.02 : undefined,
          },
        },
      ];

      if (bg === "lifestyle") {
        layers.push({
          id: "scrim",
          type: "graphic",
          zIndex: 5,
          fill: "#000000",
          bounds: { x: 0, y: 0.52, w: 1, h: 0.48 },
          opacity: 0.86,
          align: "center",
          vAlign: "bottom",
          maxLines: 1,
          maxFontPx: 20,
          minFontPx: 16,
          lockToSafeZone: false,
          animation: { profile: "none", start: 0 },
        });
      }

      if (scene.graphicHint && scene.graphicHint !== "none") {
        const graphicId =
          scene.graphicHint === "step"
            ? `step-${index + 1}`
            : `${scene.graphicHint}-icon`;
        layers.push({
          id: graphicId,
          type: "graphic",
          zIndex: 9,
          fill: scene.graphicHint === "step" ? "#C8102E" : "#F5A000",
          text: scene.graphicHint === "step" ? String(index + 1) : undefined,
          bounds:
            scene.graphicHint === "accent"
              ? { x: 0.08, y: 0.22, w: 0.05, h: 0.16 }
              : scene.graphicHint === "step"
                ? { x: 0.08, y: 0.2, w: 0.14, h: 0.08 }
                : { x: 0.28, y: 0.22, w: 0.44, h: 0.26 },
          opacity: 1,
          align: "center",
          vAlign: "middle",
          maxLines: 1,
          maxFontPx: 28,
          minFontPx: 16,
          lockToSafeZone: true,
          animation: { profile: "graphic_accent", start: 0, end: 0.4 },
        });
      }

      if (scene.includeProduct !== false && wantsProduct && bg !== "lifestyle") {
        layers.push({
          id: "product",
          type: "product",
          zIndex: 10,
          assetId: product.id,
          bounds:
            index === 0
              ? { x: 0.12, y: 0.22, w: 0.76, h: 0.46 }
              : index === payload.scenes.length - 1
                ? { x: 0.22, y: 0.18, w: 0.56, h: 0.38 }
                : { x: 0.0, y: 0.16, w: 0.98, h: 0.55 },
          opacity: 1,
          align: "center",
          vAlign: "middle",
          maxLines: 1,
          maxFontPx: 40,
          minFontPx: 20,
          lockToSafeZone: index !== 1,
          animation: {
            profile: index === 0 ? "product_reveal" : "gentle_scale",
            start: 0,
            end: 0.85,
            fromScale: index === 0 ? 0.92 : 1,
            toScale: index === 0 ? 1 : 1.03,
          },
        });
      }

      layers.push({
        id: "logo",
        type: "logo",
        zIndex: 30,
        assetId: catalog.logo.id,
        bounds: { x: 0.22, y: 0.08, w: 0.56, h: 0.09 },
        opacity: 1,
        align: "center",
        vAlign: "top",
        maxLines: 1,
        maxFontPx: 40,
        minFontPx: 20,
        lockToSafeZone: true,
        animation: { profile: "fade_in", start: 0, end: 0.35 },
      });

      layers.push({
        id: "headline",
        type: "headline",
        zIndex: 40,
        text: scene.headline,
        fill: "#FFFFFF",
        bounds: {
          x: 0.08,
          y: scene.supporting ? 0.62 : 0.68,
          w: 0.84,
          h: 0.11,
        },
        opacity: 1,
        align: "center",
        vAlign: "middle",
        maxLines: 2,
        maxFontPx: 46,
        minFontPx: 28,
        lockToSafeZone: true,
        // End before scene close so xfade does not show two headlines at once.
        animation: {
          profile: "text_reveal",
          start: 0.1,
          end: Math.max(0.6, scene.durationSeconds - 0.85),
        },
      });

      if (scene.supporting) {
        layers.push({
          id: "support",
          type: "supporting",
          zIndex: 41,
          text: scene.supporting,
          fill: "#F3F4F6",
          bounds: { x: 0.08, y: 0.74, w: 0.84, h: 0.09 },
          opacity: 1,
          align: "center",
          vAlign: "middle",
          maxLines: 3,
          maxFontPx: 26,
          minFontPx: 18,
          lockToSafeZone: true,
          animation: {
            profile: "fade_in",
            start: 0.55,
            end: Math.max(0.9, scene.durationSeconds - 0.85),
          },
        });
      }

      if (scene.includeCta || index === payload.scenes.length - 1) {
        layers.push({
          id: "cta",
          type: "cta",
          zIndex: 50,
          text: payload.cta,
          fill: bg === "brand_red" ? "#FFFFFF" : "#C8102E",
          bounds: { x: 0.18, y: 0.78, w: 0.64, h: 0.06 },
          opacity: 1,
          align: "center",
          vAlign: "middle",
          maxLines: 1,
          maxFontPx: 24,
          minFontPx: 16,
          lockToSafeZone: true,
          animation: {
            profile: "fade_in",
            start: Math.max(0.8, scene.durationSeconds - 2.2),
            end: Math.max(1.2, scene.durationSeconds - 1.6),
          },
        });
      }

      return {
        id: scene.id,
        durationSeconds: scene.durationSeconds,
        transitionOut: "fade" as const,
        message: scene.message,
        layers,
      };
    }),
  };

  const parsed = storyboardV2Schema.parse(board);
  const validation = validateStoryboardV3(parsed);
  if (!validation.ok) {
    throw new Error(
      `Storyboard validation failed: ${validation.issues
        .filter((i) => i.severity === "critical")
        .map((i) => i.message)
        .join("; ")}`
    );
  }
  return parsed;
}

/** Parse Claude/mocked freeform text into a validated StoryboardV2. */
export function parseStoryboardV2FromModelText(
  raw: string,
  catalog?: VideoAssetCatalog
): StoryboardV2 {
  const extracted = parseStructuredJson<unknown>(raw);
  return materializeStoryboardV2FromToolPayload({
    payload: extracted.value,
    catalog,
  });
}

/**
 * Offline profile templates — no AI. Used for UAT / acceptance fixtures.
 */
export function buildMockStoryboardForProfile(
  profile: VideoProfile,
  catalog?: VideoAssetCatalog
): StoryboardV2 {
  const cat = catalog ?? buildDefaultVideoAssetCatalog();
  const lifestyle = selectCleanLifestyle(cat);

  if (profile === "lifestyle_reel") {
    if (!lifestyle) {
      throw new Error("No clean lifestyle asset for lifestyle_reel profile.");
    }
    return materializeStoryboardV2FromToolPayload({
      catalog: cat,
      payload: {
        id: "b-lifestyle",
        objective: "Lifestyle journey narrative for island travel confidence.",
        concept: "Prepare, travel, arrive — one clean lifestyle photograph.",
        audience: "Drivers planning island trips",
        style: "Photography-led promotional reel",
        durationTargetSeconds: 14,
        cta: "Visit Tropical Battery",
        assetIds: [cat.logo.id, lifestyle.id],
        scenes: [
          {
            id: "prepare",
            durationSeconds: 4.5,
            message: "Ready before you leave",
            headline: "Ready before you leave",
            supporting: "A reliable start for every island trip",
            includeProduct: false,
            background: "lifestyle",
            graphicHint: "none",
          },
          {
            id: "journey",
            durationSeconds: 5,
            message: "Power for the road ahead",
            headline: "Power for the road ahead",
            supporting: "Heat, hills, stop-and-go — still ready",
            includeProduct: false,
            background: "lifestyle",
            graphicHint: "accent",
          },
          {
            id: "arrive",
            durationSeconds: 4.5,
            message: "Arrive with confidence",
            headline: "Arrive with confidence",
            includeProduct: false,
            includeCta: true,
            background: "lifestyle",
            graphicHint: "none",
          },
        ],
      },
    });
  }

  if (profile === "educational") {
    return materializeStoryboardV2FromToolPayload({
      catalog: cat,
      payload: {
        id: "c-educational",
        objective: "Three accurate battery-care tips with motion graphics.",
        concept: "Heat, short trips, clean terminals — no unsupported claims.",
        audience: "Drivers seeking maintenance guidance",
        style: "Educational motion graphics",
        durationTargetSeconds: 15,
        cta: "Ask an expert",
        assetIds: [cat.logo.id],
        scenes: [
          {
            id: "heat",
            durationSeconds: 4.5,
            message: "Heat drains batteries faster",
            headline: "Heat drains batteries faster",
            supporting:
              "Park in shade when you can — heat speeds self-discharge.",
            includeProduct: false,
            background: "studio_dark",
            graphicHint: "thermo",
          },
          {
            id: "short-trips",
            durationSeconds: 4.5,
            message: "Short trips need fuller charges",
            headline: "Short trips need fuller charges",
            supporting:
              "Brief drives may not fully recharge — take a longer run weekly when you can.",
            includeProduct: false,
            background: "studio_blue",
            graphicHint: "trip",
          },
          {
            id: "terminals",
            durationSeconds: 6,
            message: "Clean terminals keep power flowing",
            headline: "Clean terminals keep power flowing",
            supporting:
              "Check connections each season and ask a technician if unsure.",
            includeProduct: false,
            includeCta: true,
            background: "studio_dark",
            graphicHint: "terminal",
          },
        ],
      },
    });
  }

  // product_showcase + seasonal_promo share product template
  return materializeStoryboardV2FromToolPayload({
    catalog: cat,
    payload: {
      id: "a-product-spotlight",
      objective: "Premium single-product spotlight with scene variety.",
      concept: "Reveal, detail, and close on an authentic product.",
      audience: "Caribbean drivers choosing a sealed battery",
      style: "Modern commercial product ad",
      durationTargetSeconds: 12,
      cta: "Find a branch",
      assetIds: [cat.logo.id, selectPrimaryProduct(cat).id],
      scenes: [
        {
          id: "reveal",
          durationSeconds: 4,
          message: "Built for the roads you drive",
          headline: "Built for the roads you drive",
          includeProduct: true,
          background: "studio_dark",
          graphicHint: "accent",
        },
        {
          id: "detail",
          durationSeconds: 4,
          message: "Sealed. Ready. Reliable.",
          headline: "Sealed. Ready. Reliable.",
          supporting: "Maintenance-free power for Jamaican heat",
          includeProduct: true,
          background: "studio_blue",
          graphicHint: "none",
        },
        {
          id: "close",
          durationSeconds: 4,
          message: "Power you can trust",
          headline: "Power you can trust",
          includeProduct: true,
          includeCta: true,
          background: "brand_red",
          graphicHint: "none",
        },
      ],
    },
  });
}
