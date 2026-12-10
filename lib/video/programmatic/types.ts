import { z } from "zod";

export const videoSceneRoleSchema = z.enum([
  "intro",
  "product",
  "lifestyle",
  "education",
  "seasonal",
  "cta",
]);

export const videoSceneSchema = z.object({
  index: z.number().int().min(0),
  role: videoSceneRoleSchema.default("product"),
  headline: z.string().min(1).max(120),
  supportingText: z.string().max(280).optional().nullable(),
  /** Existing storage URL or local path reference — never a paid generation request. */
  imageRef: z.string().min(1),
  durationSeconds: z.number().min(1.5).max(6).default(2.5),
  motion: z.enum(["in", "out", "pan"]).default("in"),
});

export const videoStoryboardSchema = z.object({
  version: z.literal(1).default(1),
  profile: z.enum([
    "product_showcase",
    "lifestyle_reel",
    "educational",
    "seasonal_promo",
  ]),
  aspectRatio: z.literal("9:16").default("9:16"),
  width: z.literal(720).default(720),
  height: z.literal(1280).default(1280),
  brandName: z.string().default("Tropical Battery"),
  primaryColor: z.string().default("#C8102E"),
  accentColor: z.string().default("#F5A000"),
  scenes: z.array(videoSceneSchema).min(2).max(10),
  /** Optional approved audio asset URL/path. */
  audioRef: z.string().optional().nullable(),
  ctaFooter: z.string().max(80).optional().nullable(),
});

export type VideoScene = z.infer<typeof videoSceneSchema>;
export type VideoStoryboard = z.infer<typeof videoStoryboardSchema>;
export type VideoProfile = VideoStoryboard["profile"];

export type ProgrammaticVideoJobState =
  | "pending"
  | "composing_scenes"
  | "rendering"
  | "validating"
  | "uploading"
  | "ready"
  | "failed";
