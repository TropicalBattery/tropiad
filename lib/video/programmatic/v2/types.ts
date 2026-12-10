import { z } from "zod";

/** How a source file may be used — finished ads must never be default backgrounds. */
export const assetKindSchema = z.enum([
  "product_photo",
  "product_png",
  "lifestyle_photo",
  "unbranded_background",
  "brand_logo",
  "graphic",
  "gradient",
  "finished_ad",
]);

export const assetRefSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  kind: assetKindSchema,
  notes: z.string().optional(),
});

export const layerTypeSchema = z.enum([
  "background",
  "product",
  "headline",
  "supporting",
  "graphic",
  "logo",
  "cta",
]);

export const animProfileSchema = z.enum([
  "none",
  "fade_in",
  "fade_out",
  "slide_in_up",
  "slide_in_left",
  "slide_in_right",
  "product_reveal",
  "gentle_scale",
  "background_parallax",
  "photo_pan",
  "text_reveal",
  "graphic_accent",
]);

export const transitionSchema = z.enum([
  "cut",
  "fade",
  "dissolve",
  "slide_left",
]);

export const textAlignSchema = z.enum(["left", "center", "right"]);
export const vAlignSchema = z.enum(["top", "middle", "bottom"]);

/** Normalized rect: x/y/w/h in 0–1 of canvas. */
export const normRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.05).max(1),
  h: z.number().min(0.02).max(1),
});

export const layerAnimSchema = z.object({
  profile: animProfileSchema.default("none"),
  /** Seconds relative to scene start. */
  start: z.number().min(0).default(0),
  end: z.number().min(0).optional(),
  fromScale: z.number().min(0.5).max(1.5).optional(),
  toScale: z.number().min(0.5).max(1.5).optional(),
  fromOpacity: z.number().min(0).max(1).optional(),
  toOpacity: z.number().min(0).max(1).optional(),
  /** Normalized pan delta for photo/product (fraction of overscale). */
  panX: z.number().min(-0.2).max(0.2).optional(),
  panY: z.number().min(-0.2).max(0.2).optional(),
});

export const sceneLayerSchema = z.object({
  id: z.string().min(1),
  type: layerTypeSchema,
  zIndex: z.number().int().min(0).max(100).default(0),
  /** Asset id from storyboard.assets, or null for pure text/gradient layers. */
  assetId: z.string().optional().nullable(),
  text: z.string().max(160).optional().nullable(),
  fill: z.string().optional().nullable(),
  gradient: z
    .object({
      from: z.string(),
      to: z.string(),
      angleDeg: z.number().default(180),
    })
    .optional()
    .nullable(),
  bounds: normRectSchema,
  opacity: z.number().min(0).max(1).default(1),
  align: textAlignSchema.default("center"),
  vAlign: vAlignSchema.default("middle"),
  maxLines: z.number().int().min(1).max(5).default(3),
  maxFontPx: z.number().int().min(18).max(96).default(56),
  minFontPx: z.number().int().min(14).max(64).default(28),
  animation: layerAnimSchema.default({ profile: "none", start: 0 }),
  /** When true, layer must never be cropped by background motion. */
  lockToSafeZone: z.boolean().default(true),
});

export const sceneV2Schema = z.object({
  id: z.string().min(1),
  durationSeconds: z.number().min(1.5).max(8),
  transitionOut: transitionSchema.default("fade"),
  /** One primary customer message for this scene. */
  message: z.string().min(1).max(80),
  layers: z.array(sceneLayerSchema).min(1).max(16),
});

export const storyboardV2Schema = z.object({
  version: z.literal(2),
  id: z.string().min(1),
  objective: z.string().min(1).max(200),
  concept: z.string().min(1).max(280),
  audience: z.string().min(1).max(160),
  style: z.string().min(1).max(160),
  aspectRatio: z.literal("9:16").default("9:16"),
  width: z.literal(720).default(720),
  height: z.literal(1280).default(1280),
  durationTargetSeconds: z.number().min(8).max(20),
  brand: z.object({
    name: z.string().default("Tropical Battery"),
    primary: z.string().default("#C8102E"),
    accent: z.string().default("#F5A000"),
    dark: z.string().default("#111111"),
    logoAssetId: z.string().default("brand-logo"),
  }),
  assets: z.array(assetRefSchema).min(1),
  scenes: z.array(sceneV2Schema).min(2).max(8),
  cta: z.string().max(48).optional().nullable(),
  audioRef: z.string().optional().nullable(),
});

export type AssetKind = z.infer<typeof assetKindSchema>;
export type AssetRef = z.infer<typeof assetRefSchema>;
export type SceneLayer = z.infer<typeof sceneLayerSchema>;
export type SceneV2 = z.infer<typeof sceneV2Schema>;
export type StoryboardV2 = z.infer<typeof storyboardV2Schema>;
export type AnimProfile = z.infer<typeof animProfileSchema>;

export type ProgrammaticVideoJobState =
  | "pending"
  | "composing_scenes"
  | "rendering"
  | "validating"
  | "uploading"
  | "ready"
  | "failed";

export type ValidationIssue = {
  severity: "critical" | "warning";
  code: string;
  message: string;
  sceneId?: string;
  layerId?: string;
};

export type ValidationReport = {
  ok: boolean;
  issues: ValidationIssue[];
};
