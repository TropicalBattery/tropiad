import { z } from "zod";

export const carouselSlideRoleSchema = z.enum(["intro", "body", "cta"]);

export const carouselSlideBriefSchema = z.object({
  index: z.number().int().min(0),
  role: carouselSlideRoleSchema.default("body"),
  headline: z.string().min(1).max(120),
  supportingText: z.string().max(280).optional().nullable(),
  ctaText: z.string().max(48).optional().nullable(),
  instructions: z.string().max(800).optional().nullable(),
  useProductPhoto: z.boolean().optional().default(false),
  useAiBackground: z.boolean().optional().default(false),
});

export const carouselDocumentSchema = z.object({
  version: z.literal(1).default(1),
  aspectRatio: z.enum(["1:1", "4:5", "9:16"]).default("1:1"),
  slideCount: z.number().int().min(2).max(10),
  slides: z.array(carouselSlideBriefSchema).min(2).max(10),
  sharedBrandMark: z.boolean().default(true),
  /** Populated after production — public URLs in slide order. */
  slideUrls: z.array(z.string().min(1)).optional(),
});

export type CarouselSlideRole = z.infer<typeof carouselSlideRoleSchema>;
export type CarouselSlideBrief = z.infer<typeof carouselSlideBriefSchema>;
export type CarouselDocument = z.infer<typeof carouselDocumentSchema>;

export type CarouselSlideRecord = {
  id: string;
  post_id: string;
  company_id: string;
  slide_index: number;
  role: string;
  headline: string | null;
  supporting_text: string | null;
  cta_text: string | null;
  image_url: string | null;
  storage_path: string | null;
  status: string;
  error_message: string | null;
  media_provider: string | null;
  generation_attempts: number;
  creative_instructions: string | null;
};
