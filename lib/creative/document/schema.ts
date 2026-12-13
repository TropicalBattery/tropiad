import { z } from "zod";

import {
  ASPECT_RATIOS,
  LAYOUT_IDS,
  PRODUCTION_MODES,
} from "@/lib/creative/types";
import type { BackgroundStyleId } from "@/lib/creative/backgrounds";

export const CREATIVE_DOCUMENT_SCHEMA_VERSION = 1 as const;

export const CREATIVE_LAYER_TYPES = [
  "background",
  "logo",
  "product",
  "headline",
  "supporting",
  "cta",
  "facts",
  "shape",
  "icon",
] as const;

export const CREATIVE_DOCUMENT_STATUSES = [
  "draft",
  "submitted",
  "archived",
] as const;

export const CREATIVE_IMPORT_FIDELITY = [
  "reconstructed",
  "geometry_matched",
] as const;

const hexColor = z
  .string()
  .trim()
  .regex(/^#([0-9a-fA-F]{6})$/, "Expected a 6-digit hex color");

export const creativeRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
});

export const creativeTypographySchema = z.object({
  fontFamily: z.literal("Roboto").default("Roboto"),
  fontWeight: z.union([
    z.literal(400),
    z.literal(500),
    z.literal(700),
    z.literal(800),
  ]),
  fontSize: z.number().finite().positive(),
  minFontSize: z.number().finite().positive(),
  lineHeight: z.number().finite().positive(),
  align: z.enum(["start", "middle", "end"]).default("start"),
  color: hexColor,
});

const layerBase = {
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  zIndex: z.number().int().min(0).max(100),
  box: creativeRectSchema,
  opacity: z.number().min(0).max(1).default(1),
};

export const backgroundLayerSchema = z.object({
  ...layerBase,
  type: z.literal("background"),
  locked: z.boolean().default(true),
  payload: z.object({
    source: z.enum(["programmatic", "photographic_plate", "reconstructed_jpeg"]),
    backgroundStyle: z.string().min(1).max(40).nullable().optional(),
    assetRef: z.string().trim().min(1).max(500).nullable().optional(),
    fit: z.enum(["cover", "contain"]).default("cover"),
  }),
});

export const logoLayerSchema = z.object({
  ...layerBase,
  type: z.literal("logo"),
  locked: z.boolean().default(true),
  payload: z.object({
    assetRef: z.string().trim().min(1).max(500).nullable().optional(),
    fallbackWordmark: z.string().trim().min(1).max(80),
  }),
});

export const productLayerSchema = z.object({
  ...layerBase,
  type: z.literal("product"),
  payload: z.object({
    productPhotoId: z.string().uuid(),
    sku: z.string().trim().min(1).max(120).nullable().optional(),
    name: z.string().trim().min(1).max(200).nullable().optional(),
    assetRef: z.string().trim().min(1).max(500),
    mimeType: z.string().trim().max(80).nullable().optional(),
    hasTransparency: z.boolean().nullable().optional(),
  }),
});

const textLayerPayload = z.object({
  text: z.string().max(240),
  typography: creativeTypographySchema,
});

export const headlineLayerSchema = z.object({
  ...layerBase,
  type: z.literal("headline"),
  payload: textLayerPayload,
});

export const supportingLayerSchema = z.object({
  ...layerBase,
  type: z.literal("supporting"),
  payload: textLayerPayload,
});

export const ctaLayerSchema = z.object({
  ...layerBase,
  type: z.literal("cta"),
  payload: textLayerPayload,
});

export const textLayerSchema = z.discriminatedUnion("type", [
  headlineLayerSchema,
  supportingLayerSchema,
  ctaLayerSchema,
]);

export const factsLayerSchema = z.object({
  ...layerBase,
  type: z.literal("facts"),
  payload: z.object({
    facts: z.array(z.string().trim().min(1).max(240)).max(12),
    verified: z.literal(true),
    typography: creativeTypographySchema,
  }),
});

export const shapeLayerSchema = z.object({
  ...layerBase,
  type: z.literal("shape"),
  payload: z.object({
    kind: z.enum(["scrim", "cta_pill", "rail", "card"]),
    fill: hexColor,
  }),
});

export const iconLayerSchema = z.object({
  ...layerBase,
  type: z.literal("icon"),
  payload: z.object({
    kind: z.enum([
      "bolt",
      "thermo",
      "wrench",
      "shield",
      "truck",
      "gauge",
      "route",
      "sun",
    ]),
    topic: z.string().trim().max(40).nullable().optional(),
  }),
});

export const creativeLayerSchema = z.discriminatedUnion("type", [
  backgroundLayerSchema,
  logoLayerSchema,
  productLayerSchema,
  headlineLayerSchema,
  supportingLayerSchema,
  ctaLayerSchema,
  factsLayerSchema,
  shapeLayerSchema,
  iconLayerSchema,
]);

export const creativeDocumentSchema = z
  .object({
    schemaVersion: z.literal(CREATIVE_DOCUMENT_SCHEMA_VERSION),
    id: z.string().uuid(),
    companyId: z.string().uuid(),
    postId: z.string().uuid().nullable().default(null),
    kind: z.literal("still"),
    status: z.enum(CREATIVE_DOCUMENT_STATUSES).default("draft"),
    revision: z.number().int().min(1).default(1),
    aspectRatio: z.enum(ASPECT_RATIOS),
    canvas: z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
    layoutId: z.enum(LAYOUT_IDS),
    productionMode: z.enum(PRODUCTION_MODES),
    creativeStyle: z.string().trim().max(40).nullable().optional(),
    brandTokens: z.object({
      primary: hexColor,
      secondary: hexColor,
      accent: hexColor,
      background: hexColor,
      textOnDark: hexColor,
      textOnLight: hexColor,
      companyName: z.string().trim().min(1).max(80),
    }),
    assets: z.object({
      logoUrl: z.string().trim().min(1).max(500).nullable().optional(),
      backgroundPlateUrl: z.string().trim().min(1).max(500).nullable().optional(),
      productPhotoId: z.string().uuid().nullable().optional(),
      productPhotoUrl: z.string().trim().min(1).max(500).nullable().optional(),
      originalArtworkUrl: z.string().trim().min(1).max(500).nullable().optional(),
    }),
    provenance: z.object({
      source: z.enum(["manual", "imported_post", "template"]),
      importedFromPostId: z.string().uuid().nullable().optional(),
      fidelity: z.enum(CREATIVE_IMPORT_FIDELITY).nullable().optional(),
      notes: z.array(z.string().max(240)).max(12).default([]),
      createdBy: z.string().trim().max(120).nullable().optional(),
      createdAt: z.string().min(1),
      updatedAt: z.string().min(1),
    }),
    copy: z.object({
      headline: z.string().trim().min(1).max(120),
      supportingText: z.string().trim().max(240).nullable().optional(),
      callToAction: z.string().trim().max(80).nullable().optional(),
      verifiedProductFacts: z
        .array(z.string().trim().min(1).max(240))
        .max(12)
        .default([]),
    }),
    layers: z.array(creativeLayerSchema).min(2).max(24),
    validation: z
      .object({
        lastRenderedAt: z.string().nullable().optional(),
        passed: z.boolean().nullable().optional(),
        issues: z
          .array(
            z.object({
              code: z.string(),
              severity: z.enum(["warning", "error"]),
              message: z.string(),
              layerId: z.string().optional(),
            })
          )
          .default([]),
      })
      .default({ issues: [] }),
  })
  .strict();

export type CreativeRect = z.infer<typeof creativeRectSchema>;
export type CreativeLayer = z.infer<typeof creativeLayerSchema>;
export type CreativeDocument = z.infer<typeof creativeDocumentSchema>;
export type CreativeDocumentStatus = (typeof CREATIVE_DOCUMENT_STATUSES)[number];
export type CreativeImportFidelity = (typeof CREATIVE_IMPORT_FIDELITY)[number];

export function parseCreativeDocument(input: unknown): CreativeDocument | null {
  const parsed = creativeDocumentSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function assertCreativeDocument(input: unknown): CreativeDocument {
  return creativeDocumentSchema.parse(input);
}

export function layerByType<T extends CreativeLayer["type"]>(
  document: CreativeDocument,
  type: T
): Extract<CreativeLayer, { type: T }> | undefined {
  return document.layers.find((layer) => layer.type === type) as
    | Extract<CreativeLayer, { type: T }>
    | undefined;
}

export type CreativeBackgroundStyle = BackgroundStyleId;
